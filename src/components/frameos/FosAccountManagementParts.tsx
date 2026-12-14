'use client'

import { useEffect, useState } from 'react'
import { AppIcon } from '@/components/ui/icons'
import { PasswordInput } from '@/components/ui/PasswordInput'
import { apiFetch } from '@/lib/api-fetch'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import {
  type AccountRole,
  type AccountStatus,
} from '@/lib/account/permissions'
import type { AccountCredits } from '@/lib/account/credits'
import type { DailyUsagePayload } from '@/lib/billing/daily-limit'
import { isValidDailyPointLimitInput } from '@/lib/billing/daily-limit-policy'
import type { PointMode } from '@/lib/billing/point-mode'
import { ViewportDialogLayer } from './ViewportDialogLayer'
import { useDialogDismiss } from './use-dialog-dismiss'
import './team-accounts.css'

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
  /** 积分方式；管理账号为 null。 */
  pointMode?: PointMode | null
  /** 每日用量上限（积分），null 表示不限制。 */
  dailyLimitPoints: number | null
  /** 今日（上海自然日）已用积分，读接口返回。 */
  usageToday?: DailyUsagePayload | null
  managerPaid90dPoints?: number
  createdAt: string
  updatedAt: string
  lastLoginAt: string | null
}

interface ManagedWorkspace {
  manager: ManagedAccount
  subaccounts: ManagedAccount[]
  usage: { projects: number; assets: number }
}

export type CreditOperationKind = 'recharge' | 'allocate' | 'reclaim'

interface CreditLedgerPayload {
  balance: {
    availablePoints: number
    frozenPoints: number
    totalSpentPoints: number
  }
  transactions: Array<{
    id: string
    type: string
    amountPoints: number
    balanceAfterPoints: number | null
    counterpartName?: string | null
    paidBy?: 'manager'
    description: string | null
    createdAt: string
  }>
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
  /** 每日用量上限（积分），unlimited 表示不限制，0 禁止生成。 */
  dailyPointLimit: string
  /** 只有工作区账号弹窗提供该字段；平台后台的草稿没有它，因此不显示积分方式。 */
  pointMode?: PointMode
}

function formatPointsValue(value: number) {
  return value.toLocaleString('zh-CN', { maximumFractionDigits: 4 })
}

/**
 * 账号列表里的「今日用量 / 上限」单元格，平台管理台与工作区账号页共用。
 */
export function DailyUsageCell({ usage }: { usage?: DailyUsagePayload | null }) {
  const usedPoints = usage?.usedPoints ?? 0
  const limitPoints = usage?.limitPoints ?? null
  if (limitPoints === null) {
    return (
      <span className="grid gap-1 text-[10px] text-[var(--fos-text-3)]">
        <span>今日 <strong className="text-[12px] text-[var(--fos-text-1)]">{formatPointsValue(usedPoints)}</strong> 积分</span>
        <small className="text-[var(--fos-success)]">unlimited · 不限量</small>
      </span>
    )
  }
  if (limitPoints === 0) {
    return <span className="grid gap-1 text-[10px] text-[var(--fos-text-3)]">
      <span>今日 <strong className="text-[12px] text-[var(--fos-text-1)]">{formatPointsValue(usedPoints)}</strong> 积分</span>
      <small className="text-[var(--fos-danger-text)]">禁止生成 · 上限 0</small>
    </span>
  }

  const ratio = limitPoints > 0 ? usedPoints / limitPoints : 1
  const barTone = ratio >= 1 ? 'bg-[var(--fos-danger)]' : ratio >= 0.8 ? 'bg-[var(--fos-warning)]' : 'bg-[var(--fos-success)]'
  const textTone = ratio >= 1 ? 'text-[var(--fos-danger-text)]' : ratio >= 0.8 ? 'text-[var(--fos-warning)]' : 'text-[var(--fos-success)]'
  return (
    <span className="grid gap-1 text-[10px] text-[var(--fos-text-3)]">
      <span>
        <strong className={`text-[12px] ${textTone}`}>{formatPointsValue(usedPoints)}</strong>
        <span className="text-[var(--fos-text-4)]"> / {formatPointsValue(limitPoints)} 积分</span>
      </span>
      <span className="h-1 w-full overflow-hidden rounded-full bg-[var(--fos-fill-mid)]">
        <i className={`block h-full rounded-full ${barTone}`} style={{ width: `${Math.min(100, Math.max(2, Math.round(ratio * 100)))}%` }} />
      </span>
      <small className={usage?.exceeded ? 'text-[var(--fos-danger-text)]' : 'text-[var(--fos-text-3)]'}>
        {usage?.exceeded ? '今日额度已用尽' : `剩余 ${formatPointsValue(usage?.remainingPoints ?? 0)} 积分`}
      </small>
    </span>
  )
}

export function AccountCapabilitiesNotice() {
  return (
    <section className="fos-accounts-card mb-5 overflow-hidden rounded-[9px] border border-[var(--fos-border-mid)] bg-[rgb(var(--nori-bg-2))]">
      <div className="px-5 py-4">
        <h2 className="text-[13px] font-bold text-[var(--fos-text-1)]">统一创作能力</h2>
        <p className="mt-1 text-[10px] leading-5 text-[var(--fos-text-3)]">子账号均可使用剧本、资产、分镜、工具箱和无限画布。管理员仅管理账号、额度和项目组长身份；项目访问范围由项目成员关系决定。</p>
      </div>
    </section>
  )
}

export function AccountDialog({
  mode,
  draft,
  target,
  operatorRole,
  workspaces,
  allowAccountTypeChoice = true,
  saving,
  error,
  initialPointMode,
  currentPoints,
  onDraft,
  onClose,
  onSubmit,
}: {
  mode: 'create' | 'edit'
  draft: AccountDraft
  target: ManagedAccount | null
  operatorRole: AccountRole
  workspaces: ManagedWorkspace[]
  allowAccountTypeChoice?: boolean
  saving: boolean
  error: string
  initialPointMode?: PointMode
  currentPoints?: number | null
  onDraft: (draft: AccountDraft) => void
  onClose: () => void
  onSubmit: () => void
}) {
  const platformOperator = operatorRole === 'super_admin'
  const creatingManager = mode === 'create' && draft.accountType === 'manager'
  const editingManagementAccount = mode === 'edit' && Boolean(target?.isManager)
  const showZeroPointWarning = mode === 'edit'
    && initialPointMode === 'unlimited'
    && draft.pointMode === 'allocated'
    && (currentPoints ?? 0) <= 0
  const canEditStatus = mode === 'edit'
    && target?.role !== 'super_admin'
    && (platformOperator || !editingManagementAccount)
  const title = mode === 'create'
    ? creatingManager ? '添加管理账号' : '添加子账号'
    : `编辑 ${draft.username}`
  const pointModeOptions = [
    { value: 'unlimited', title: '无限积分', desc: '自己的积分不够时，自动从管理账号补足差额' },
    { value: 'allocated', title: '分配积分', desc: '只用分配给他的积分，用完即停止生成' },
  ] as const
  useDialogDismiss(true, onClose, !saving)

  return (
    <ViewportDialogLayer>
    <div className="fos-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) onClose() }}>
      <section role="dialog" aria-modal="true" aria-label={title} className="account-management-dialog fos-accounts-dialog fos-dialog w-full max-w-[700px]">
        <div className="fos-dialog-head">
          <div>
            <h2 className="text-[16px] font-bold text-[var(--fos-text-1)]">{title}</h2>
            <p className="mt-1 text-[11px] text-[var(--fos-text-3)]">子账号拥有统一创作能力；项目组长可创建项目并管理项目成员。</p>
          </div>
          <button type="button" className="fos-icon-btn" disabled={saving} onClick={onClose} aria-label="关闭"><AppIcon name="close" className="h-4 w-4" /></button>
        </div>

        <div className="fos-dialog-body">
          {mode === 'create' && platformOperator && allowAccountTypeChoice ? (
            <div className="mb-5 grid grid-cols-2 gap-2">
              {([
                ['manager', '管理账号', '拥有独立工作区，可管理自己的角色子账号'],
                ['subaccount', '子账号', '归属于指定管理账号，拥有统一创作能力'],
              ] as const).map(([value, label, description]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => onDraft({
                    ...draft,
                    accountType: value,
                    ...(value === 'subaccount' && !draft.managerId
                      ? { managerId: workspaces.find((workspace) => workspace.manager.status === 'active')?.manager.id || '' }
                      : {}),
                  })}
                  className={`rounded-[10px] border p-3 text-left ${draft.accountType === value ? 'border-[var(--fos-primary-border)] bg-[var(--fos-primary-soft)]' : 'border-[var(--fos-border-mid)] bg-[var(--fos-fill-soft)]'}`}
                >
                  <span className="block text-[12px] font-semibold text-[var(--fos-text-1)]">{label}</span>
                  <span className="mt-1 block text-[9px] leading-4 text-[var(--fos-text-3)]">{description}</span>
                </button>
              ))}
            </div>
          ) : null}

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block">
              <span className="mb-2 block text-[11px] font-semibold text-[var(--fos-text-2)]">登录账号</span>
              <input
                className="fos-input w-full"
                value={draft.username}
                autoComplete="off"
                onChange={(event) => onDraft({ ...draft, username: event.target.value })}
                placeholder={creatingManager ? '例如 manager-us' : '例如 writer-01'}
              />
            </label>
            <label className="block">
              <span className="mb-2 block text-[11px] font-semibold text-[var(--fos-text-2)]">
                {mode === 'create' ? '初始密码' : '重置密码（留空则不修改）'}
              </span>
              <PasswordInput
                className="fos-input w-full"
                value={draft.password}
                autoComplete="new-password"
                onChange={(event) => onDraft({ ...draft, password: event.target.value })}
                placeholder="至少 8 位；首次登录或重置后需修改"
              />
            </label>
          </div>

          {!creatingManager && !editingManagementAccount ? (
            <>
              {platformOperator ? (
                <label className="mt-5 block">
                  <span className="mb-2 block text-[11px] font-semibold text-[var(--fos-text-2)]">所属管理账号</span>
                  <select
                    className="fos-input w-full"
                    value={draft.managerId}
                    onChange={(event) => onDraft({ ...draft, managerId: event.target.value })}
                  >
                    {workspaces.map((workspace) => (
                      <option key={workspace.manager.id} value={workspace.manager.id} disabled={workspace.manager.status === 'disabled'}>
                        {workspace.manager.username}{workspace.manager.isPlatformAdmin ? '（平台 Admin 工作区）' : ''}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}

              <label className="mt-5 flex items-start gap-3 rounded-[10px] border border-[var(--fos-border-mid)] bg-[var(--fos-fill-soft)] p-4">
                <input type="checkbox" className="mt-1 h-4 w-4 accent-[var(--fos-primary)]" checked={draft.projectLeader} onChange={(event) => onDraft({ ...draft, projectLeader: event.target.checked })} />
                <span><strong className="block text-[12px] font-semibold text-[var(--fos-text-1)]">设为项目组长</strong><small className="mt-1 block text-[10px] leading-5 text-[var(--fos-text-3)]">可创建项目，并随时添加或移除项目成员。取消后保留已有项目可见性，但不再具有组长管理权。</small></span>
              </label>
            </>
          ) : (
            <div className="mt-5 rounded-[10px] border border-[var(--fos-primary-border)] bg-[var(--fos-primary-soft)] px-4 py-3">
              <span className="text-[12px] font-semibold text-[var(--fos-primary-text)]">
                {target?.isPlatformAdmin ? '平台 Admin' : '管理账号'}
              </span>
              <p className="mt-1 text-[10px] leading-5 text-[var(--fos-text-3)]">
                {target?.isPlatformAdmin ? '平台最高权限账号，不能停用、改角色或删除。' : '拥有独立工作区及全部生产权限，角色不可修改。'}
              </p>
            </div>
          )}

          {canEditStatus ? (
            <label className="mt-5 block">
              <span className="mb-2 block text-[11px] font-semibold text-[var(--fos-text-2)]">账号状态</span>
              <select
                className="fos-input w-full"
                value={draft.status}
                onChange={(event) => onDraft({ ...draft, status: event.target.value as AccountStatus })}
              >
                <option value="active">启用</option>
                <option value="disabled">停用</option>
              </select>
            </label>
          ) : null}

          {draft.accountType === 'subaccount' && draft.pointMode !== undefined ? (
            <div className="mt-5 block">
              <span id="account-point-mode-label" className="mb-2 block text-[11px] font-semibold text-[var(--fos-text-2)]">积分方式</span>
              <div role="radiogroup" aria-labelledby="account-point-mode-label" className="grid grid-cols-2 gap-2">
                {pointModeOptions.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={draft.pointMode === option.value}
                    data-testid={`account-point-mode-${option.value}`}
                    onClick={() => onDraft({ ...draft, pointMode: option.value })}
                    onKeyDown={(event) => {
                      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
                      event.preventDefault()
                      onDraft({ ...draft, pointMode: draft.pointMode === 'unlimited' ? 'allocated' : 'unlimited' })
                    }}
                    className={`rounded-[10px] border p-3 text-left ${draft.pointMode === option.value ? 'border-[var(--fos-primary-border)] bg-[var(--fos-primary-soft)]' : 'border-[var(--fos-border-mid)] bg-[var(--fos-fill-soft)]'}`}
                  >
                    <span className="block text-[12px] font-semibold text-[var(--fos-text-1)]">{option.title}</span>
                    <span className="mt-1 block text-[10px] leading-4 text-[var(--fos-text-3)]">{option.desc}</span>
                  </button>
                ))}
              </div>
              <span className="mt-1.5 block text-[10px] leading-4 text-[var(--fos-text-3)]">两种方式下，成员的每次生成都记在成员自己的账上。</span>
              {showZeroPointWarning ? (
                <span role="alert" className="mt-1.5 block text-[10px] leading-4 text-[var(--fos-warning)]">该成员当前积分为 0，改为“分配积分”后将无法生成，请保存后给他分配积分。</span>
              ) : null}
            </div>
          ) : null}

          <div className="mt-5 block">
            <label className="mb-3 block">
              <span className="mb-2 block text-[11px] font-semibold text-[var(--fos-text-2)]">每日用量模式</span>
              <select className="fos-input w-full" aria-label="每日用量模式"
                value={draft.dailyPointLimit === 'unlimited' ? 'unlimited' : draft.dailyPointLimit === '0' ? 'blocked' : 'limited'}
                onChange={(event) => onDraft({ ...draft, dailyPointLimit: event.target.value === 'unlimited' ? 'unlimited' : event.target.value === 'blocked' ? '0' : '1000' })}
              >
                <option value="unlimited">unlimited · 不限量</option>
                <option value="blocked">0 · 禁止生成</option>
                <option value="limited">设置每日积分上限</option>
              </select>
            </label>
            <label className="block">
            <span className="mb-2 block text-[11px] font-semibold text-[var(--fos-text-2)]">每日用量上限（积分）</span>
            <input
              className="fos-input w-full"
              inputMode="numeric"
              disabled={draft.dailyPointLimit === 'unlimited'}
              value={draft.dailyPointLimit === 'unlimited' ? '' : draft.dailyPointLimit}
              onChange={(event) => onDraft({ ...draft, dailyPointLimit: event.target.value.replace(/[^\d]/g, '') })}
              placeholder={draft.dailyPointLimit === 'unlimited' ? 'unlimited · 不限量' : '0 禁止生成，正数为每日额度'}
            />
            </label>
            <span className="mt-1.5 block text-[10px] leading-4 text-[var(--fos-text-3)]">
              100 积分 = ¥1。0 禁止生成；unlimited 不限量；正数按上海时间每天 00:00 重置。
              保存后立即生效，不清空已用积分、不补充余额；已提交的任务不会被强制取消。
            </span>
          </div>

          {mode === 'create' ? (
            <div className="mt-5 rounded-[10px] border border-[var(--fos-border-mid)] bg-[var(--fos-fill-soft)] px-4 py-3">
              <p className="text-[11px] leading-5 text-[var(--fos-text-2)]">{draft.accountType === 'subaccount'
                ? '新账号积分默认为 0，积分方式默认“无限积分”。之后可以随时分配或收回积分，所有变动都会记录到账本。'
                : '新账号积分默认为 0。创建后请使用独立的充值、分配或收回操作，所有变动都会记录到账本。'}</p>
            </div>
          ) : null}

          {target?.id && draft.password ? (
            <p className="mt-4 rounded-[8px] border border-[var(--fos-warning)]/25 bg-[var(--fos-warning-soft)] px-3 py-2 text-[11px] text-[var(--fos-warning)]">
              重置密码会使该账号已有登录立即失效。
            </p>
          ) : null}
          {error ? <p role="alert" className="mt-4 rounded-[8px] border border-[var(--fos-danger)]/25 bg-[var(--fos-danger-soft)] px-3 py-2 text-[11px] text-[var(--fos-danger-text)]">{error}</p> : null}
        </div>

        <div className="fos-dialog-foot">
          <button type="button" className="fos-btn fos-btn-lg fos-btn-ghost" onClick={onClose} disabled={saving}>取消</button>
          <button type="button" className="fos-btn fos-btn-lg fos-btn-primary" onClick={onSubmit} disabled={saving || !isValidDailyPointLimitInput(draft.dailyPointLimit)}>
            {saving ? '保存中…' : mode === 'create' ? '创建账号' : '保存修改'}
          </button>
        </div>
      </section>
    </div>
    </ViewportDialogLayer>
  )
}

const CREDIT_OPERATION_COPY: Record<CreditOperationKind, { title: string; action: string; hint: string }> = {
  recharge: {
    title: '充值积分',
    action: '确认充值',
    hint: '平台向管理账号增发积分，不扣减平台 Admin 余额。',
  },
  allocate: {
    title: '分配积分',
    action: '确认分配',
    hint: '积分将从你的账号转入该成员，成员生成时先用这部分积分。',
  },
  reclaim: {
    title: '收回积分',
    action: '确认收回',
    hint: '把该成员的可用积分收回到你的账号。冻结中（正在生成）的积分不能收回。',
  },
}

const CREDIT_TRANSACTION_LABELS: Record<string, string> = {
  recharge: '平台充值',
  allocate_out: '分配给子账号',
  allocate_in: '管理账号分配',
  reclaim_out: '积分被收回',
  reclaim_in: '收回子账号积分',
  auto_allocate_out: '自动分配给子账号',
  auto_allocate_in: '管理账号自动分配',
  usage: '服务消耗',
  consume: '服务消耗',
  refund: '消费退回',
}

function transactionNote(description: string | null) {
  if (!description) return ''
  try {
    const payload = JSON.parse(description) as { note?: unknown }
    return typeof payload.note === 'string' ? payload.note : ''
  } catch {
    return description.length > 80 ? `${description.slice(0, 80)}…` : description
  }
}

export function CreditLedgerDialog({
  target,
  onClose,
}: {
  target: ManagedAccount
  onClose: () => void
}) {
  const [payload, setPayload] = useState<CreditLedgerPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  useDialogDismiss(true, onClose)

  useEffect(() => {
    let active = true
    const load = async () => {
      setLoading(true)
      setError('')
      try {
        const response = await apiFetch(`/api/admin/accounts/${target.id}/credits`, {
          cache: 'no-store',
          signal: AbortSignal.timeout(15_000),
        })
        if (!response.ok) throw new Error(await readApiErrorMessage(response, '获取积分流水失败'))
        const next = await response.json() as CreditLedgerPayload
        if (active) setPayload(next)
      } catch (loadError) {
        if (active) setError(loadError instanceof Error ? loadError.message : '获取积分流水失败')
      } finally {
        if (active) setLoading(false)
      }
    }
    void load()
    return () => { active = false }
  }, [target.id])

  return (
    <ViewportDialogLayer>
    <div className="fos-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <section role="dialog" aria-modal="true" aria-label="积分账户流水" className="credit-ledger-dialog fos-accounts-dialog fos-dialog w-full max-w-[780px]">
        <div className="fos-dialog-head">
          <div><h2 className="text-[16px] font-bold text-[var(--fos-text-1)]">积分账户流水</h2><p className="mt-1 text-[11px] text-[var(--fos-text-3)]">{target.username} · 最近 50 条不可变账本记录</p></div>
          <button type="button" className="fos-icon-btn" onClick={onClose} aria-label="关闭"><AppIcon name="close" className="h-4 w-4" /></button>
        </div>
        <div className="fos-dialog-body">
          {loading ? <div className="py-16 text-center text-[12px] text-[var(--fos-text-3)]">正在核对余额与流水…</div> : error ? <div className="rounded-lg border border-[var(--fos-danger)]/25 bg-[var(--fos-danger-soft)] px-4 py-3 text-[12px] text-[var(--fos-danger-text)]">{error}</div> : payload ? (
            <>
              <div className="grid gap-3 sm:grid-cols-3">
                {[
                  ['可用积分', payload.balance.availablePoints],
                  ['冻结积分', payload.balance.frozenPoints],
                  ['累计消费', payload.balance.totalSpentPoints],
                ].map(([label, value]) => <div key={String(label)} className="rounded-xl border border-[var(--fos-border-mid)] bg-[var(--fos-fill-soft)] px-4 py-3"><span className="text-[11px] text-[var(--fos-text-3)]">{label}</span><strong className="mt-1.5 block text-[19px] text-[var(--fos-text-1)]">{Number(value).toLocaleString('zh-CN', { maximumFractionDigits: 4 })}</strong></div>)}
              </div>
              <div className="mt-4 min-w-0 overflow-x-auto rounded-xl border border-[var(--fos-border-mid)]">
                <div className="min-w-[620px]"><div className="grid grid-cols-[130px_1fr_130px_150px] gap-3 border-b border-[var(--fos-border-mid)] bg-[var(--fos-fill-soft)] px-4 py-3 text-[10px] font-semibold text-[var(--fos-text-3)]"><span>时间</span><span>类型 / 备注</span><span className="text-right">积分变动</span><span className="text-right">变动后余额</span></div>
                {payload.transactions.length ? payload.transactions.map((transaction) => {
                  const note = transactionNote(transaction.description)
                  return <div key={transaction.id} className="grid grid-cols-[130px_1fr_130px_150px] items-center gap-3 border-b border-[var(--fos-border-soft)] px-4 py-3 text-[11px] last:border-0"><span className="text-[var(--fos-text-3)]">{new Date(transaction.createdAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Shanghai' })}</span><span className="min-w-0"><strong className="block text-[var(--fos-text-1)]">{CREDIT_TRANSACTION_LABELS[transaction.type] || transaction.type}{transaction.counterpartName ? ` · ${transaction.counterpartName}` : ''}{transaction.paidBy === 'manager' ? <span className="ml-2 rounded-full border border-[var(--fos-border-strong)] bg-[var(--fos-fill-soft)] px-2 py-0.5 text-[9px] text-[var(--fos-text-2)]">管理账号代付</span> : null}</strong>{note ? <small className="mt-1 block truncate text-[var(--fos-text-3)]">{note}</small> : null}</span><strong className={`text-right ${transaction.amountPoints >= 0 ? 'text-[var(--fos-success)]' : 'text-[var(--fos-warning)]'}`}>{transaction.amountPoints >= 0 ? '+' : ''}{transaction.amountPoints.toLocaleString('zh-CN', { maximumFractionDigits: 4 })}</strong><span className="text-right text-[var(--fos-text-2)]">{transaction.balanceAfterPoints === null ? '—' : transaction.balanceAfterPoints.toLocaleString('zh-CN', { maximumFractionDigits: 4 })}</span></div>
                }) : <div className="py-12 text-center text-[11px] text-[var(--fos-text-4)]">暂无积分变动</div>}
                </div>
              </div>
            </>
          ) : null}
        </div>
      </section>
    </div>
    </ViewportDialogLayer>
  )
}

export function BulkAllocateDialog({
  targets,
  availablePoints,
  saving,
  error,
  onClose,
  onRemove,
  onSubmit,
}: {
  targets: ManagedAccount[]
  availablePoints: number
  saving: boolean
  error: string
  onClose: () => void
  onRemove: (userId: string) => void
  onSubmit: (input: { points: number; note: string }) => void
}) {
  const [points, setPoints] = useState('')
  const [note, setNote] = useState('')
  const parsedPoints = Number(points)
  const valid = Number.isSafeInteger(parsedPoints) && parsedPoints > 0 && parsedPoints <= 2_000_000_000
  const total = valid ? parsedPoints * targets.length : 0
  const remaining = availablePoints - total
  const canSubmit = valid && targets.length >= 1 && targets.length <= 100 && remaining >= 0 && !saving
  useDialogDismiss(true, onClose, !saving)
  const submit = () => { if (canSubmit) onSubmit({ points: parsedPoints, note }) }
  return (
    <ViewportDialogLayer>
      <div className="fos-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) onClose() }}>
        <section role="dialog" aria-modal="true" aria-label="批量分配积分" className="fos-accounts-dialog fos-dialog w-full max-w-[700px]" onKeyDown={(event) => {
          if (event.key === 'Enter' && event.target instanceof HTMLElement && event.target.dataset.creditNote !== 'true') { event.preventDefault(); submit() }
        }}>
          <div className="fos-dialog-head">
            <div><h2 className="text-[16px] font-bold text-[var(--fos-text-1)]">批量分配积分</h2><p className="mt-1 text-[11px] text-[var(--fos-text-3)]">给所选成员分配相同数量的积分。</p></div>
            <button type="button" className="fos-icon-btn" disabled={saving} onClick={onClose} aria-label="关闭"><AppIcon name="close" className="h-4 w-4" /></button>
          </div>
          <div className="fos-dialog-body">
            <label className="block"><span className="mb-2 block text-[11px] font-semibold text-[var(--fos-text-2)]">每人分配积分</span>
              <input data-testid="bulk-allocate-points" className="fos-input w-full" type="number" min="1" step="1" inputMode="numeric" autoFocus value={points} onChange={(event) => setPoints(event.target.value)} placeholder="请输入正整数积分" />
            </label>
            <div className="mt-4 overflow-hidden rounded-[10px] border border-[var(--fos-border-mid)]">
              <div className="grid grid-cols-[1fr_110px_120px_50px] gap-3 border-b border-[var(--fos-border-mid)] bg-[var(--fos-fill-soft)] px-4 py-3 text-[10px] text-[var(--fos-text-3)]"><span>成员</span><span>当前积分</span><span>近90天代付</span><span /></div>
              <div className="max-h-[220px] overflow-y-auto">
                {targets.length ? targets.map((target) => <div key={target.id} data-testid={`bulk-allocate-row-${target.id}`} className="grid grid-cols-[1fr_110px_120px_50px] items-center gap-3 border-b border-[var(--fos-border-soft)] px-4 py-3 text-[11px] last:border-0"><span className="truncate text-[var(--fos-text-1)]">{target.username}</span><span>{formatPointsValue(target.credits.points)}</span><span>{formatPointsValue(target.managerPaid90dPoints || 0)}</span><button type="button" data-testid={`bulk-allocate-remove-${target.id}`} className="text-[var(--fos-text-3)] underline disabled:opacity-30" disabled={saving} onClick={() => onRemove(target.id)}>移除</button></div>) : <p className="px-4 py-6 text-center text-[11px] text-[var(--fos-text-3)]">请至少选择一名成员</p>}
              </div>
            </div>
            <div data-testid="bulk-allocate-total" className="mt-4 rounded-[10px] border border-[var(--fos-border-mid)] bg-[var(--fos-fill-soft)] px-4 py-3 text-[12px]">
              <p>合计 {targets.length} 人 × {valid ? formatPointsValue(parsedPoints) : '—'} = {formatPointsValue(total)} 积分</p>
              <p className="mt-2 text-[var(--fos-text-2)]">你的可用积分 {formatPointsValue(availablePoints)} → 分配后剩余 <strong className={remaining < 0 ? 'text-[var(--fos-danger-text)]' : 'text-[var(--fos-text-1)]'}>{formatPointsValue(remaining)}</strong></p>
              {valid && remaining < 0 ? <p className="mt-2 text-[10px] text-[var(--fos-danger-text)]">可用积分不足：需要 {formatPointsValue(total)} 积分，当前可用 {formatPointsValue(availablePoints)} 积分。</p> : null}
              {targets.length > 100 ? <p className="mt-2 text-[10px] text-[var(--fos-danger-text)]">一次最多给 100 人分配</p> : null}
            </div>
            <label className="mt-4 block"><span className="mb-2 block text-[11px] font-semibold text-[var(--fos-text-2)]">备注（可选）</span><input data-credit-note="true" className="fos-input w-full" maxLength={200} value={note} onChange={(event) => setNote(event.target.value)} /></label>
            {error ? <p role="alert" className="mt-4 rounded-[8px] border border-[var(--fos-danger)]/25 bg-[var(--fos-danger-soft)] px-3 py-2 text-[11px] text-[var(--fos-danger-text)]">{error}</p> : null}
          </div>
          <div className="fos-dialog-foot"><button type="button" className="fos-btn fos-btn-lg fos-btn-ghost" onClick={onClose} disabled={saving}>取消</button><button type="button" data-testid="bulk-allocate-submit" className="fos-btn fos-btn-lg fos-btn-primary" disabled={!canSubmit} onClick={submit}>{saving ? '处理中…' : '确认分配'}</button></div>
        </section>
      </div>
    </ViewportDialogLayer>
  )
}

export function CreditOperationDialog({
  operation,
  target,
  sourceBalancePoints,
  saving,
  error,
  onClose,
  onSubmit,
}: {
  operation: CreditOperationKind
  target: ManagedAccount
  sourceBalancePoints?: number | null
  saving: boolean
  error: string
  onClose: () => void
  onSubmit: (input: { points: number; note: string }) => void
}) {
  const [points, setPoints] = useState('')
  const [note, setNote] = useState('')
  const copy = CREDIT_OPERATION_COPY[operation]
  const parsedPoints = Number(points)
  const precisionValid = operation === 'reclaim'
    ? Number.isFinite(parsedPoints) && Math.abs(parsedPoints * 10_000 - Math.round(parsedPoints * 10_000)) <= 0.00001
    : Number.isSafeInteger(parsedPoints)
  const valid = precisionValid && parsedPoints > 0 && parsedPoints <= 2_000_000_000
    && (operation === 'recharge' || typeof sourceBalancePoints !== 'number' || parsedPoints <= sourceBalancePoints)
  const unlimitedAvailable = (operation === 'allocate' || operation === 'reclaim') && typeof sourceBalancePoints === 'number'
    && sourceBalancePoints > 0
    && Number.isFinite(sourceBalancePoints)
    && sourceBalancePoints <= 2_000_000_000
  const currentTargetPoints = target.credits.points
  const projectedTargetPoints = operation === 'recharge' && valid
    ? currentTargetPoints + parsedPoints
    : currentTargetPoints
  useDialogDismiss(true, onClose, !saving)

  return (
    <ViewportDialogLayer>
    <div className="fos-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) onClose() }}>
      <section role="dialog" aria-modal="true" aria-label={copy.title} className="fos-accounts-dialog fos-dialog credit-operation-dialog w-full max-w-[500px]" onKeyDown={(event) => {
        if (event.key === 'Enter' && event.target instanceof HTMLElement && event.target.dataset.creditNote !== 'true') {
          event.preventDefault()
          if (!saving && valid) onSubmit({ points: parsedPoints, note })
        }
      }}>
        <div className="fos-dialog-head">
          <div>
            <h2 className="text-[16px] font-bold text-[var(--fos-text-1)]">{copy.title}</h2>
            <p className="mt-1 text-[11px] text-[var(--fos-text-3)]">目标账号：{target.username}</p>
          </div>
          <button type="button" className="fos-icon-btn" disabled={saving} onClick={onClose} aria-label="关闭">
            <AppIcon name="close" className="h-4 w-4" />
          </button>
        </div>
        <div className="fos-dialog-body">
          <div className="rounded-[10px] border border-[var(--fos-primary-border)] bg-[var(--fos-primary-soft)] px-4 py-3 text-[11px] leading-5 text-[var(--fos-text-2)]">
            {copy.hint} 换算标准：¥1 = 100 积分。
          </div>
          {operation === 'recharge' ? (
            <div className="mt-4 grid grid-cols-[1fr_auto_1fr_auto_1fr] items-center gap-2 rounded-[12px] border border-[var(--fos-border-mid)] bg-[var(--fos-bg-4)] px-4 py-4 text-center">
              <span><small className="block text-[10px] text-[var(--fos-text-3)]">当前余额</small><strong className="mt-1 block text-[15px] text-[var(--fos-text-1)]">{currentTargetPoints.toLocaleString('zh-CN')}</strong></span>
              <span className="text-[15px] text-[var(--fos-text-3)]">+</span>
              <span><small className="block text-[10px] text-[var(--fos-text-3)]">本次充值</small><strong className="mt-1 block text-[15px] text-[var(--fos-text-2)]">{valid ? parsedPoints.toLocaleString('zh-CN') : '—'}</strong></span>
              <span className="text-[15px] text-[var(--fos-text-3)]">=</span>
              <span><small className="block text-[10px] text-[var(--fos-text-3)]">充值后余额</small><strong className="mt-1 block text-[15px] text-[var(--fos-success)]">{projectedTargetPoints.toLocaleString('zh-CN')}</strong></span>
            </div>
          ) : null}
          {typeof sourceBalancePoints === 'number' && operation !== 'recharge' ? (
            <div className="mt-4 flex items-center justify-between rounded-[9px] border border-[var(--fos-border-mid)] bg-[var(--fos-fill-soft)] px-4 py-3">
              <span className="text-[11px] text-[var(--fos-text-3)]">{operation === 'allocate' ? '你的可用积分' : '该成员可用积分'}</span>
              <strong className="text-[15px] text-[var(--fos-text-1)]">{sourceBalancePoints.toLocaleString('zh-CN', { maximumFractionDigits: 4 })} 积分</strong>
            </div>
          ) : null}
          {unlimitedAvailable ? (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="fos-btn fos-btn-ghost"
                disabled={saving}
                onClick={() => setPoints(String(operation === 'allocate' ? Math.floor(sourceBalancePoints) : sourceBalancePoints))}
              >
                全部
              </button>
              <small className="text-[10px] leading-4 text-[var(--fos-text-3)]">
                {operation === 'reclaim'
                  ? '“全部”按成员当前可用积分填写，可保留 4 位小数，不留零头。'
                  : '“全部”按你的可用积分向下取整填写。'}
              </small>
            </div>
          ) : null}
          <label className="mt-4 block">
            <span className="mb-2 block text-[11px] font-semibold text-[var(--fos-text-2)]">积分数量</span>
            <input
              className="fos-input w-full"
              type="number"
              min={operation === 'reclaim' ? 0.0001 : 1}
              step={operation === 'reclaim' ? 0.0001 : 1}
              inputMode="numeric"
              autoFocus
              value={points}
              onChange={(event) => setPoints(event.target.value)}
              placeholder={operation === 'reclaim' ? '可输入小数积分，或点击全部' : '请输入正整数积分'}
            />
            {valid ? <span className="mt-2 block text-[10px] text-[var(--fos-text-3)]">{operation === 'allocate' ? `分配后你剩余 ${formatPointsValue((sourceBalancePoints || 0) - parsedPoints)} 积分；该成员 ${formatPointsValue(currentTargetPoints)} → ${formatPointsValue(currentTargetPoints + parsedPoints)} 积分` : operation === 'reclaim' ? `收回后该成员剩余 ${formatPointsValue(currentTargetPoints - parsedPoints)} 积分` : `人民币等值 ¥${(parsedPoints / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`}</span> : null}
          </label>
          <label className="mt-4 block">
            <span className="mb-2 block text-[11px] font-semibold text-[var(--fos-text-2)]">备注（选填）</span>
            <input
              className="fos-input w-full"
              maxLength={200}
              data-credit-note="true"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="例如：7 月作品额度"
            />
          </label>
          {error ? <p role="alert" className="mt-4 rounded-[8px] border border-[var(--fos-danger)]/25 bg-[var(--fos-danger-soft)] px-3 py-2 text-[11px] text-[var(--fos-danger-text)]">{error}</p> : null}
        </div>
        <div className="fos-dialog-foot">
          <button type="button" className="fos-btn fos-btn-lg fos-btn-ghost" onClick={onClose} disabled={saving}>取消</button>
          <button
            type="button"
            className="fos-btn fos-btn-lg fos-btn-primary"
            disabled={saving || !valid}
            onClick={() => onSubmit({ points: parsedPoints, note })}
          >
            {saving ? '处理中…' : copy.action}
          </button>
        </div>
      </section>
    </div>
    </ViewportDialogLayer>
  )
}
