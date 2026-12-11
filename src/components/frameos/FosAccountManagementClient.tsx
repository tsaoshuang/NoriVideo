'use client'

import { confirmAction } from '@/lib/ui/feedback'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useSession } from 'next-auth/react'
import { AppIcon } from '@/components/ui/icons'
import { statTileStyle } from '@/components/workspace/stat-tile-hue'
import { apiFetch } from '@/lib/api-fetch'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import type { AccountCredits } from '@/lib/account/credits'
import { createCreditIdempotencyKey, notifyBalanceChanged, subscribeBalanceChanges } from '@/lib/billing/client'
import { createLatestRequestTracker } from '@/lib/api/latest-request'
import {
  type AccountRole,
  type AccountStatus,
} from '@/lib/account/permissions'
import {
  emptyModelUsageSummary,
  formatUsageMoney,
  type ModelUsageSummary,
} from '@/lib/platform-services/model-type-usage'
import { FosShell } from './FosShell'
import { TeamManagementTabs } from './TeamManagementTabs'
import {
  AccountDialog,
  CreditLedgerDialog,
  CreditOperationDialog,
  DailyUsageCell,
  AccountCapabilitiesNotice,
  BulkAllocateDialog,
} from './FosAccountManagementParts'
import type { DailyUsagePayload } from '@/lib/billing/daily-limit'
import type { PointMode } from '@/lib/billing/point-mode'
import { updateDailyUsageLimit } from '@/lib/billing/daily-limit-display'
import { dailyLimitSaveMessage } from '@/lib/billing/daily-limit-policy'

interface ManagedAccount {
  id: string
  username: string
  role: AccountRole
  status: AccountStatus
  projectLeader: boolean
  isPlatformAdmin: boolean
  isManager: boolean
  parentAccountId: string | null
  workspaceOwnerId: string | null
  credits: AccountCredits
  pointMode: PointMode | null
  dailyLimitPoints: number | null
  usageToday?: DailyUsagePayload | null
  createdAt: string
  updatedAt: string
  lastLoginAt: string | null
  usage: ModelUsageSummary
  managerPaid90dPoints?: number
}

interface ManagedWorkspace {
  manager: ManagedAccount
  subaccounts: ManagedAccount[]
  usage: ModelUsageSummary & { projects: number; assets: number }
}

interface AccountDraft {
  accountType: 'manager' | 'subaccount'
  managerId: string
  username: string
  password: string
  projectLeader: boolean
  status: AccountStatus
  coinCredits: string
  pointCredits: string
  dailyPointLimit: string
  pointMode: PointMode
}

const NEW_ACCOUNT_DRAFT: AccountDraft = {
  accountType: 'subaccount',
  managerId: '',
  username: '',
  password: '',
  projectLeader: false,
  status: 'active',
  coinCredits: '0',
  pointCredits: '0',
  dailyPointLimit: 'unlimited',
  pointMode: 'unlimited',
}

function formatDate(value: string | null) {
  if (!value) return '从未登录'
  return new Date(value).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Shanghai',
  })
}

function formatNumber(value: number) {
  return new Intl.NumberFormat('zh-CN', {
    notation: value >= 100_000 ? 'compact' : 'standard',
    maximumFractionDigits: 1,
  }).format(value)
}

function Credits({ credits }: { credits: AccountCredits }) {
  return (
    <span className="flex items-center gap-2 text-[10px] text-white/55">
      <span className="inline-flex items-center gap-1"><i className="flex h-4 w-4 items-center justify-center rounded-full bg-amber-400 text-[9px] not-italic text-amber-950">¥</i>{credits.coins}</span>
      <span className="inline-flex items-center gap-1"><i className="flex h-4 w-4 items-center justify-center rounded-full bg-[var(--fos-brand-solid)] text-[8px] not-italic text-on-brand">◆</i>{credits.points}</span>
    </span>
  )
}

export function FosAccountManagementClient() {
  const { data: session } = useSession()
  const [workspace, setWorkspace] = useState<ManagedWorkspace | null>(null)
  const [loading, setLoading] = useState(true)
  const [pageError, setPageError] = useState('')
  const [pageNotice, setPageNotice] = useState('')
  const [mode, setMode] = useState<'create' | 'edit' | null>(null)
  const [target, setTarget] = useState<ManagedAccount | null>(null)
  const [draft, setDraft] = useState<AccountDraft>(NEW_ACCOUNT_DRAFT)
  const [saving, setSaving] = useState(false)
  const [deletingId, setDeletingId] = useState('')
  const [dialogError, setDialogError] = useState('')
  const [creditOperation, setCreditOperation] = useState<'reclaim' | 'allocate' | null>(null)
  const [creditTarget, setCreditTarget] = useState<ManagedAccount | null>(null)
  const [ledgerTarget, setLedgerTarget] = useState<ManagedAccount | null>(null)
  const [creditRequestKey, setCreditRequestKey] = useState('')
  const [creditSaving, setCreditSaving] = useState(false)
  const [creditError, setCreditError] = useState('')
  const accountsRequests = useRef(createLatestRequestTracker())
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [bulkAllocating, setBulkAllocating] = useState(false)
  const [bulkSaving, setBulkSaving] = useState(false)
  const [bulkError, setBulkError] = useState('')
  const [bulkRequestKey, setBulkRequestKey] = useState('')

  const loadAccounts = useCallback(async (silent = false) => {
    if (session?.user?.role !== 'admin') return
    const request = accountsRequests.current.begin()
    if (!silent) setLoading(true)
    setPageError('')
    try {
      const response = await apiFetch(`/api/admin/accounts?refresh=${Date.now()}`, { cache: 'no-store' })
      if (!response.ok) throw new Error(await readApiErrorMessage(response, '获取子账号失败'))
      const payload = await response.json() as { workspaces?: ManagedWorkspace[] }
      if (!accountsRequests.current.isCurrent(request)) return
      setWorkspace(Array.isArray(payload.workspaces) ? payload.workspaces[0] || null : null)
    } catch (error) {
      if (!accountsRequests.current.isCurrent(request)) return
      setPageError(error instanceof Error ? error.message : '获取子账号失败')
    } finally {
      if (accountsRequests.current.isCurrent(request)) setLoading(false)
    }
  }, [session?.user?.role])

  useEffect(() => { void loadAccounts() }, [loadAccounts])
  useEffect(() => {
    const requests = accountsRequests.current
    const refresh = () => void loadAccounts(true)
    const unsubscribe = subscribeBalanceChanges(refresh)
    window.addEventListener('focus', refresh)
    return () => { unsubscribe(); window.removeEventListener('focus', refresh); requests.invalidate() }
  }, [loadAccounts])

  const openCreate = () => {
    setTarget(null)
    setDraft({
      ...NEW_ACCOUNT_DRAFT,
      managerId: workspace?.manager.id || '',
    })
    setDialogError('')
    setMode('create')
  }

  const openEdit = (account: ManagedAccount) => {
    setTarget(account)
    setDraft({
      accountType: 'subaccount',
      managerId: workspace?.manager.id || '',
      username: account.username,
      password: '',
      projectLeader: account.projectLeader,
      status: account.status,
      coinCredits: String(account.credits.coins),
      pointCredits: String(account.credits.points),
      dailyPointLimit: account.dailyLimitPoints === null ? 'unlimited' : String(account.dailyLimitPoints),
      pointMode: account.pointMode ?? 'unlimited',
    })
    setDialogError('')
    setMode('edit')
  }

  const submit = async () => {
    setSaving(true)
    setDialogError('')
    try {
      const isCreate = mode === 'create'
      const response = await apiFetch(
        isCreate ? '/api/admin/accounts' : `/api/admin/accounts/${target?.id || ''}`,
        {
          method: isCreate ? 'POST' : 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...(isCreate ? { accountType: 'subaccount' } : {}),
            username: draft.username.trim(),
            projectLeader: draft.projectLeader,
            dailyPointLimit: draft.dailyPointLimit === 'unlimited' ? 'unlimited' : Number(draft.dailyPointLimit),
            pointMode: draft.pointMode,
            ...(!isCreate ? { status: draft.status } : {}),
            ...(draft.password ? { password: draft.password } : {}),
          }),
        },
      )
      if (!response.ok) throw new Error(await readApiErrorMessage(response, '保存子账号失败'))
      const payload = await response.json() as { account?: ManagedAccount }
      accountsRequests.current.invalidate()
      const updated = payload.account
      if (updated && !isCreate) {
        setWorkspace((current) => current ? {
          ...current,
          subaccounts: current.subaccounts.map((item) => item.id === updated.id
            ? { ...item, ...updated, usageToday: updateDailyUsageLimit(item.usageToday, updated.dailyLimitPoints) }
            : item),
        } : current)
      }
      setPageNotice(dailyLimitSaveMessage(updated?.dailyLimitPoints ?? null))
      setMode(null)
      notifyBalanceChanged()
      await loadAccounts(true)
    } catch (error) {
      setDialogError(error instanceof Error ? error.message : '保存子账号失败')
    } finally {
      setSaving(false)
    }
  }

  const openCreditOperation = (operation: 'reclaim' | 'allocate', account: ManagedAccount) => {
    setCreditOperation(operation)
    setCreditTarget(account)
    setCreditRequestKey(createCreditIdempotencyKey(operation, account.id))
    setCreditError('')
  }

  const mutateCredits = async ({ points, note }: { points: number; note: string }) => {
    if (!creditOperation || !creditTarget || !creditRequestKey) return
    setCreditSaving(true)
    setCreditError('')
    try {
      const response = await apiFetch(`/api/admin/accounts/${creditTarget.id}/credits`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': creditRequestKey,
        },
        body: JSON.stringify({ operation: creditOperation, points, note, idempotencyKey: creditRequestKey }),
        signal: AbortSignal.timeout(15_000),
      })
      if (!response.ok) {
        throw new Error(await readApiErrorMessage(response, creditOperation === 'reclaim' ? '收回积分失败' : '分配积分失败'))
      }
      setCreditOperation(null)
      setCreditTarget(null)
      setCreditRequestKey('')
      notifyBalanceChanged()
      void loadAccounts(true)
    } catch (error) {
      setCreditError(error instanceof DOMException && error.name === 'TimeoutError'
        ? '积分请求超时，系统会使用同一请求编号安全重试，不会重复入账。请再次点击确认。'
        : error instanceof Error ? error.message : '积分操作失败')
    } finally {
      setCreditSaving(false)
    }
  }

  const deleteAccount = async (account: ManagedAccount) => {
    if (!await confirmAction({
      title: `删除子账号「${account.username}」？`,
      message: '删除后该账号将无法登录，此操作不可撤销。',
      confirmLabel: '删除',
      danger: true,
    })) return
    setDeletingId(account.id)
    setPageError('')
    try {
      const response = await apiFetch(`/api/admin/accounts/${account.id}`, { method: 'DELETE' })
      if (!response.ok) throw new Error(await readApiErrorMessage(response, '删除子账号失败'))
      await loadAccounts()
    } catch (error) {
      setPageError(error instanceof Error ? error.message : '删除子账号失败')
    } finally {
      setDeletingId('')
    }
  }

  const subaccounts = workspace?.subaccounts || []
  const selectedAccounts = subaccounts.filter((account) => selectedIds.has(account.id))
  const openBulkAllocate = () => {
    setBulkRequestKey(crypto.randomUUID())
    setBulkError('')
    setBulkAllocating(true)
  }
  const bulkAllocate = async ({ points, note }: { points: number; note: string }) => {
    if (!bulkRequestKey) return
    setBulkSaving(true)
    setBulkError('')
    try {
      const response = await apiFetch('/api/admin/accounts/bulk-credits', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': bulkRequestKey },
        body: JSON.stringify({ points, userIds: selectedAccounts.map((account) => account.id), note, idempotencyKey: bulkRequestKey }),
      })
      if (!response.ok) throw new Error(response.status === 403 ? '没有权限执行这个操作。' : await readApiErrorMessage(response, '批量分配失败'))
      const result = await response.json() as { allocated: Array<{ idempotent: boolean }> }
      const replayed = result.allocated.filter((row) => row.idempotent).length
      setPageNotice(`已给 ${result.allocated.length} 名成员各分配 ${points.toLocaleString('zh-CN')} 积分${replayed ? `（其中 ${replayed} 人之前已分配过，这次没有重复扣）` : ''}`)
      setBulkAllocating(false)
      setSelectedIds(new Set())
      notifyBalanceChanged()
      await loadAccounts(true)
    } catch (error) {
      setBulkError(error instanceof Error ? error.message : '网络异常，请重试。')
    } finally {
      setBulkSaving(false)
    }
  }
  const toggleSelected = (id: string) => setSelectedIds((current) => {
    const next = new Set(current)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })

  return (
    <FosShell activeKey="accounts">
      <div className="fos-scroll">
        <section className="mx-auto w-full max-w-[1180px] px-8 py-7">
          <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h1 className="text-[24px] font-bold text-[var(--fos-text-1)]">团队管理</h1>
              <p className="mt-1 text-[12px] text-[var(--fos-text-3)]">统一创作能力，集中管理账号、项目组长、状态、密码、积分和用量。</p>
            </div>
            <button type="button" className="fos-btn fos-btn-primary" onClick={openCreate}>
              <AppIcon name="plus" className="h-4 w-4" />添加子账号
            </button>
          </div>

          <TeamManagementTabs active="members" />

          <div className="mb-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {([
              ['total', '我的可用积分', formatNumber(workspace?.manager.credits.points || 0)],
              ['memberTotal', '成员可用积分合计', formatNumber(subaccounts.reduce((sum, account) => sum + (account.credits.points || 0), 0))],
              ['subaccounts', '角色子账号', subaccounts.length],
              ['projects', '工作区作品', workspace?.usage.projects || 0],
              ['assets', '工作区资产', workspace?.usage.assets || 0],
              ...((workspace?.usage.byType || emptyModelUsageSummary().byType).map((row): [string, string, string] => (
                [row.type, `${row.label}模型`, formatUsageMoney(row.cost)]
              ))),
            ] as Array<[string, string, string | number]>).map(([key, label, value]) => (
              <div key={label} style={statTileStyle(key)} className="fos-stat-tile px-5 py-4">
                <span className="text-[12px] text-[var(--fos-text-3)]">{label}</span>
                <strong className="mt-2 block text-[22px] text-[var(--hue)]">{value}</strong>
              </div>
            ))}
          </div>

          <AccountCapabilitiesNotice />
          {pageNotice ? <div role="status" className="mb-4 rounded-[9px] border border-emerald-400/20 bg-emerald-400/10 px-4 py-3 text-[12px] text-emerald-200">{pageNotice}</div> : null}

          {pageError ? (
            <div className="mb-4 flex items-center justify-between rounded-[9px] border border-red-400/20 bg-red-400/10 px-4 py-3 text-[12px] text-red-200">
              <span>{pageError}</span>
              <button type="button" className="underline" onClick={() => void loadAccounts()}>重试</button>
            </div>
          ) : null}

          <section className="workspace-account-table overflow-hidden rounded-[9px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)]">
            <div className="flex items-center justify-between border-b border-[var(--fos-border-soft)] px-5 py-4">
              <div>
                <h2 className="text-[13px] font-bold text-[var(--fos-text-1)]">{workspace?.manager.username || '当前管理账号'}的子账号</h2>
                <p className="mt-1 text-[11px] leading-5 text-[var(--fos-text-3)]">成员点生成，积分记在成员自己的账上。“无限积分”的成员积分不够时，自动从你的账号补足差额；“分配积分”的成员只用分配给他的积分。每日额度 0 禁止生成，unlimited 不限每日用量。</p>
              </div>
              <button type="button" data-testid="bulk-allocate-open" className="fos-btn fos-btn-ghost" disabled={!selectedIds.size} onClick={openBulkAllocate}>批量分配（{selectedIds.size}）</button>
            </div>
            <div className="overflow-x-auto">
              <div className="min-w-[1660px] w-full">
                <div className="grid grid-cols-[36px_minmax(170px,1.2fr)_120px_80px_130px_120px_130px_210px_130px_360px] gap-3 border-b border-white/[.055] px-5 py-3 text-[11px] font-semibold text-[var(--fos-text-3)] [&>*]:min-w-0">
                  <span><input type="checkbox" data-testid="account-select-all" aria-label="全选启用子账号" checked={subaccounts.some((account) => account.status === 'active' && selectedIds.has(account.id)) && subaccounts.filter((account) => account.status === 'active').every((account) => selectedIds.has(account.id))} onChange={() => setSelectedIds(new Set(subaccounts.filter((account) => account.status === 'active' && !selectedIds.has(account.id)).length ? subaccounts.filter((account) => account.status === 'active').map((account) => account.id) : []))} /></span><span>子账号</span><span>身份</span><span>状态</span><span>个人积分</span><span title="近 90 天管理账号为该成员承担的积分：切换前直接从管理账号扣的生成，加上切换后自动补足给该成员的积分。">近90天代付</span><span>今日额度 / 用量</span><span>模型金额</span><span>最后登录</span>
                  <span className="sticky right-0 z-10 -my-3 flex items-center justify-end border-l border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)] py-3 pl-3 text-[var(--fos-text-3)]">操作</span>
                </div>
                {loading ? (
                  <div className="px-5 py-12 text-center text-[11px] text-[var(--fos-text-3)]">正在加载子账号…</div>
                ) : subaccounts.length === 0 ? (
                  <div className="px-5 py-12 text-center text-[11px] text-[var(--fos-text-3)]">当前工作区还没有子账号</div>
                ) : subaccounts.map((account) => (
                    <div key={account.id} className="grid grid-cols-[36px_minmax(170px,1.2fr)_120px_80px_130px_120px_130px_210px_130px_360px] items-center gap-3 border-b border-white/[.045] px-5 py-4 last:border-b-0 [&>*]:min-w-0">
                      <input type="checkbox" data-testid={`account-select-${account.id}`} aria-label={`选择 ${account.username}`} checked={selectedIds.has(account.id)} disabled={account.status !== 'active'} title={account.status !== 'active' ? '已停用的账号不能分配' : '选择成员'} onChange={() => toggleSelected(account.id)} />
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--fos-primary-soft)] text-[var(--fos-primary-text)]"><AppIcon name="user" className="h-4 w-4" /></span>
                        <span className="truncate text-[12px] font-semibold text-[var(--fos-text-1)]">{account.username}</span>
                      </div>
                      <span className={`w-fit rounded-full border px-2 py-1 text-[10px] font-semibold ${account.projectLeader ? 'border-sky-400/25 bg-sky-400/[.08] text-sky-200' : 'border-white/15 bg-white/[.04] text-[var(--fos-text-3)]'}`}>{account.projectLeader ? '项目组长' : '创作成员'}</span>
                      <span className={`flex w-fit items-center gap-1.5 text-[10px] ${account.status === 'active' ? 'text-emerald-300' : 'text-[var(--fos-text-3)]'}`}>
                        <i className={`h-1.5 w-1.5 rounded-full ${account.status === 'active' ? 'bg-emerald-400' : 'bg-white/25'}`} />
                        {account.status === 'active' ? '启用' : '停用'}
                      </span>
                      <span className="flex flex-col gap-1">
                        <Credits credits={account.credits} />
                        <span className={`w-fit rounded-full border px-2 py-1 text-[10px] font-semibold ${account.pointMode === 'allocated' ? 'border-white/15 bg-white/[.04] text-[var(--fos-text-3)]' : 'border-emerald-400/25 bg-emerald-400/[.08] text-emerald-200'}`}>
                          {account.pointMode === 'allocated' ? '分配积分' : '无限积分'}
                        </span>
                      </span>
                      <span className="text-[11px] text-[var(--fos-text-3)]">{formatNumber(account.managerPaid90dPoints || 0)}</span>
                      <DailyUsageCell usage={account.usageToday} />
                      <span className="grid grid-cols-2 gap-x-3 gap-y-1 text-[10px] text-[var(--fos-text-3)]">
                        {(account.usage.byType || emptyModelUsageSummary().byType).map((row) => (
                          <span key={row.type}>
                            {row.label}
                            <strong className="ml-1 text-[12px] text-[var(--fos-text-1)]">{formatUsageMoney(row.cost)}</strong>
                          </span>
                        ))}
                      </span>
                      <span className="text-[10px] text-[var(--fos-text-3)]">{formatDate(account.lastLoginAt)}</span>
                      <span className="sticky right-0 z-10 -my-4 flex shrink-0 items-center justify-end gap-2 border-l border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)] py-4 pl-3">
                        <button type="button" className="fos-btn fos-btn-ghost fos-btn-sm" onClick={() => setLedgerTarget(account)}>流水</button>
                        <button type="button" className="fos-btn fos-btn-ghost fos-btn-sm" onClick={() => openCreditOperation('allocate', account)}>分配</button>
                        <button type="button" className="fos-btn fos-btn-ghost fos-btn-sm" disabled={account.credits.points <= 0} title="把该成员的积分收回到管理账号" onClick={() => openCreditOperation('reclaim', account)}>收回</button>
                        <button type="button" className="fos-btn fos-btn-primary fos-btn-sm" onClick={() => openEdit(account)}>设置额度</button>
                        <button type="button" className="fos-btn fos-btn-ghost fos-btn-sm" onClick={() => openEdit(account)}>编辑</button>
                        <button type="button" className="fos-btn fos-btn-danger fos-btn-sm" title="删除子账号" aria-label={`删除子账号 ${account.username}`} disabled={deletingId === account.id} onClick={() => void deleteAccount(account)}>
                          <AppIcon name="trash" className="h-3.5 w-3.5" />
                          {deletingId === account.id ? '删除中…' : '删除'}
                        </button>
                      </span>
                    </div>
                ))}
              </div>
            </div>
          </section>
        </section>
      </div>

      {mode ? (
        <AccountDialog
          mode={mode}
          draft={draft}
          target={target}
          operatorRole="admin"
          workspaces={workspace ? [workspace] : []}
          saving={saving}
          error={dialogError}
          initialPointMode={target?.pointMode ?? 'unlimited'}
          currentPoints={target?.credits.points ?? null}
          onDraft={(next) => setDraft({ ...next, pointMode: next.pointMode ?? 'unlimited' })}
          onClose={() => setMode(null)}
          onSubmit={() => void submit()}
        />
      ) : null}
      {bulkAllocating ? (
        <BulkAllocateDialog
          targets={selectedAccounts}
          availablePoints={workspace?.manager.credits.points || 0}
          saving={bulkSaving}
          error={bulkError}
          onClose={() => { if (!bulkSaving) { setBulkAllocating(false); setBulkRequestKey('') } }}
          onRemove={(id) => toggleSelected(id)}
          onSubmit={(input) => void bulkAllocate(input)}
        />
      ) : null}
      {creditOperation && creditTarget ? (
        <CreditOperationDialog
          operation={creditOperation}
          target={creditTarget}
          sourceBalancePoints={creditOperation === 'allocate' ? workspace?.manager.credits.points : creditTarget.credits.points}
          saving={creditSaving}
          error={creditError}
          onClose={() => { if (!creditSaving) { setCreditOperation(null); setCreditTarget(null); setCreditRequestKey('') } }}
          onSubmit={(input) => void mutateCredits(input)}
        />
      ) : null}
      {ledgerTarget ? <CreditLedgerDialog target={ledgerTarget} onClose={() => setLedgerTarget(null)} /> : null}
    </FosShell>
  )
}
