'use client'

import { Fragment, useCallback, useEffect, useState } from 'react'
import { useLocale } from 'next-intl'
import { useRouter } from 'next/navigation'
import { FosShell } from '@/components/frameos/FosShell'
import { ViewportDialogLayer } from '@/components/frameos/ViewportDialogLayer'
import { FixedInviteCodeCard, type FixedInviteCodeData } from '@/components/invites/FixedInviteCodeCard'
import {
  STUDENT_ACCESS_FILTER_OPTIONS,
  StudentAccessExpiryModal,
  resolveStudentAccessMeta,
  type StudentAccessExpiryTarget,
  type StudentAccessStatusFilter,
} from '@/components/invites/StudentAccessExpiryModal'
import { AppIcon, Copy, EyeOff, KeyRound } from '@/components/ui/icons'
import { apiFetch } from '@/lib/api-fetch'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import { copyTextToClipboard } from '@/lib/ui/clipboard'
import { notify } from '@/lib/ui/feedback'
import { useScreencastCleanMode } from '@/lib/ui/screencast-mode'

type RangeKey = 'month' | '7d' | 'today' | 'all'
type StatusFilter = 'all' | 'redeemed' | 'active' | 'disabled'
type RoleFilter = 'all' | 'student' | 'sub_agent'

interface AccessSummaryCounts {
  totalStudents: number
  permanentCount: number
  trialActiveCount: number
  expiringSoonCount: number
  expiredCount: number
  paidCount: number
  subAgentCount: number
}

interface SubAgentStudentRow {
  redemptionId?: string | null
  codeId: string
  code: string
  label: string | null
  redeemedAt: string | null
  userId: string
  nicknameMasked: string
  phoneMasked: string | null
  membershipTier: string
  accessUnlockedAt?: string | null
  accessExpiresAt?: string | null
  accessStatus?: string
  isSubAgent: boolean
  remainingPoints: number
  totalConsumedPoints: number
  totalConsumedCny: number
  periodConsumedPoints: number
  periodConsumedCny: number
  totalPaidCny: number
  paidOrderCount: number
  lastActiveAt: string | null
  downstreamUserCount: number
  downstreamConsumedPoints: number
  downstreamConsumedCny: number
}

interface SubAgentSummary {
  enabled: boolean
  depth: number
  issuedCount: number
  redeemedCount: number
  downstreamUserCount: number
  subAgentCount: number
  downstreamConsumedPoints: number
  downstreamConsumedCny: number
  downstreamPeriodConsumedPoints: number
  downstreamPeriodConsumedCny: number
  downstreamPaidCny: number
  downstreamPaidOrders: number
  downstreamRemainingPoints: number
  teamConsumedPoints: number
  teamConsumedCny: number
  teamPeriodConsumedPoints: number
  teamPeriodConsumedCny: number
  teamPaidCny: number
  teamPaidOrders: number
  teamRemainingPoints: number
}

interface SubAgentLedgerItem extends SubAgentSummary {
  userId: string
  nicknameMasked: string
  phoneMasked: string | null
  invitedByUserId: string
  invitedByName: string
  inviteCode: string | null
  ownRemainingPoints: number
  ownConsumedPoints: number
  ownConsumedCny: number
  ownPeriodConsumedPoints: number
  ownPeriodConsumedCny: number
  ownPaidCny: number
  ownPaidOrders: number
  lastActiveAt: string | null
  students: SubAgentStudentRow[]
}

interface IssuerOverview {
  canIssue: boolean
  issuerName: string
  quota: number | null
  remainingQuota: number | null
  defaultBonusPoints: number
  fixedCode?: FixedInviteCodeData | null
  range: RangeKey
  totalIssued: number
  redeemedCount: number
  activeUnusedCount: number
  disabledCount: number
  totalConsumedCny: number
  totalConsumedPoints: number
  periodConsumedCny: number
  periodConsumedPoints: number
  totalPaidCny: number
  totalPaidOrders: number
  totalRemainingPoints: number
  directRedeemedCount?: number
  directConsumedCny?: number
  directConsumedPoints?: number
  directPeriodConsumedCny?: number
  directPeriodConsumedPoints?: number
  directPaidCny?: number
  directPaidOrders?: number
  directRemainingPoints?: number
  subAgentCount?: number
  indirectRedeemedCount?: number
  indirectConsumedCny?: number
  indirectConsumedPoints?: number
  indirectPeriodConsumedCny?: number
  indirectPeriodConsumedPoints?: number
  indirectPaidCny?: number
  indirectPaidOrders?: number
  indirectRemainingPoints?: number
  totalTeamRedeemedCount?: number
  subAgents?: SubAgentLedgerItem[]
}

interface InvitedAccountRow {
  userId: string
  nicknameMasked: string
  phoneMasked: string | null
  membershipTier: string
  accessUnlockedAt?: string | null
  accessExpiresAt?: string | null
  accessStatus?: string
  inviteIssuerEnabled?: boolean
  remainingPoints: number
  totalConsumedPoints: number
  totalConsumedCny: number
  periodConsumedPoints: number
  periodConsumedCny: number
  totalPaidCny: number
  paidOrderCount: number
  registeredAt: string
  lastActiveAt: string | null
}

interface InviteCodeRow {
  id: string
  redemptionId?: string | null
  codeId?: string | null
  code: string
  label: string | null
  status: 'active' | 'redeemed' | 'disabled' | 'expired'
  bonusPoints: number
  createdAt: string
  expiresAt: string | null
  redeemedAt: string | null
  redeemedByUserId?: string | null
  account?: InvitedAccountRow | null
  invitedAccount?: InvitedAccountRow | null
  subAgent?: SubAgentSummary | null
  subTreeStats?: SubAgentSummary | null
}

interface UsageBreakdownResponse {
  code: { id: string; code: string; label: string | null; status: string; redeemedAt: string | null }
  account: InvitedAccountRow | null
  byType: Array<{ category: string; costCny: number; points: number; count: number }>
  dailyTrend: Array<{ date: string; costCny: number; points: number }>
}

const RANGE_LABELS: Record<RangeKey, string> = {
  month: '本月',
  '7d': '近7天',
  today: '今日',
  all: '全部',
}

const CATEGORY_LABELS: Record<string, string> = {
  image: '图像生成',
  video: '视频生成',
  llm: '剧本 / 文本对话',
  audio: '语音 / 配音',
  other: '其他算力',
}

export function InviteIssuerPortalClient() {
  const locale = useLocale()
  const router = useRouter()
  const [screencastCleanMode, setScreencastCleanMode] = useScreencastCleanMode()

  const [range, setRange] = useState<RangeKey>('month')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [accessStatusFilter, setAccessStatusFilter] = useState<StudentAccessStatusFilter>('all')
  const [roleFilter, setRoleFilter] = useState<RoleFilter>('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [appliedQuery, setAppliedQuery] = useState('')
  const [page, setPage] = useState(1)

  const [overview, setOverview] = useState<IssuerOverview | null>(null)
  const [fixedCode, setFixedCode] = useState<FixedInviteCodeData | null>(null)
  const [accessSummary, setAccessSummary] = useState<AccessSummaryCounts | null>(null)
  const [codes, setCodes] = useState<InviteCodeRow[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  // Usage breakdown drawer/modal & student access expiry modal state
  const [usageLoading, setUsageLoading] = useState(false)
  const [usageModal, setUsageModal] = useState<UsageBreakdownResponse | null>(null)
  const [expiryModalTarget, setExpiryModalTarget] = useState<StudentAccessExpiryTarget | null>(null)
  const [mutatingId, setMutatingId] = useState<string | null>(null)
  const [expandedSubAgentIds, setExpandedSubAgentIds] = useState<Record<string, boolean>>({})

  const loadData = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const codesParams = new URLSearchParams({
        range,
        status: statusFilter,
        accessStatus: accessStatusFilter,
        roleFilter,
        q: appliedQuery,
        page: String(page),
        pageSize: '20',
      })
      const [ovRes, listRes] = await Promise.all([
        apiFetch(`/api/invites/overview?range=${range}`, { cache: 'no-store' }),
        apiFetch(`/api/invites/codes?${codesParams.toString()}`, { cache: 'no-store' }),
      ])
      if (!ovRes.ok) throw new Error(await readApiErrorMessage(ovRes, '加载邀请码汇总失败'))
      if (!listRes.ok) throw new Error(await readApiErrorMessage(listRes, '加载邀请码列表失败'))
      const ovJson = (await ovRes.json()) as { overview: IssuerOverview }
      const listJson = (await listRes.json()) as {
        fixedCode?: FixedInviteCodeData | null
        accessSummary?: AccessSummaryCounts | null
        items: InviteCodeRow[]
        total: number
      }
      setOverview(ovJson.overview)
      setFixedCode(ovJson.overview?.fixedCode ?? listJson.fixedCode ?? null)
      setAccessSummary(listJson.accessSummary ?? null)
      setCodes(Array.isArray(listJson.items) ? listJson.items : [])
      setTotal(Number(listJson.total || 0))
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载数据失败')
    } finally {
      setLoading(false)
    }
  }, [range, statusFilter, accessStatusFilter, roleFilter, appliedQuery, page])

  useEffect(() => {
    void loadData()
  }, [loadData])

  const buildSignupUrl = (code: string) => {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://lanmiaoai.com'
    return `${origin}/${locale}/auth/signup?code=${encodeURIComponent(code)}`
  }

  const handleCopyCode = async (code: string, asLink: boolean) => {
    const text = asLink ? buildSignupUrl(code) : code
    const ok = await copyTextToClipboard(text)
    notify(ok ? (asLink ? '专属注册链接已复制' : `邀请码 ${code} 已复制`) : '复制失败，请手动选中复制', ok ? 'success' : 'error')
  }

  const handleDisableCode = async (row: InviteCodeRow) => {
    if (mutatingId) return
    const targetId = row.codeId || row.id
    setMutatingId(row.id)
    try {
      const res = await apiFetch(`/api/invites/codes/${encodeURIComponent(targetId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'disable' }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '作废邀请码失败'))
      notify(`邀请码 ${row.code} 已停用`, 'info')
      await loadData()
    } catch (err) {
      notify(err instanceof Error ? err.message : '作废邀请码失败', 'error')
    } finally {
      setMutatingId(null)
    }
  }

  const openUsageDetailByTarget = async (params: {
    codeId: string
    userId?: string | null
    redemptionId?: string | null
  }) => {
    setUsageLoading(true)
    setUsageModal(null)
    try {
      const qs = new URLSearchParams({ days: '14' })
      if (params.userId) qs.set('userId', params.userId)
      if (params.redemptionId) qs.set('redemptionId', params.redemptionId)
      const res = await apiFetch(
        `/api/invites/codes/${encodeURIComponent(params.codeId)}/usage?${qs.toString()}`,
        { cache: 'no-store' },
      )
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '加载消耗明细失败'))
      const data = (await res.json()) as UsageBreakdownResponse
      setUsageModal(data)
    } catch (err) {
      notify(err instanceof Error ? err.message : '加载消耗明细失败', 'error')
    } finally {
      setUsageLoading(false)
    }
  }

  const openUsageDetail = async (row: InviteCodeRow) => {
    const account = row.account ?? row.invitedAccount ?? null
    const codeId = row.codeId || row.id
    const userId = row.redeemedByUserId || account?.userId || null
    const redemptionId = row.redemptionId || (row.codeId && row.id !== row.codeId ? row.id : null)
    await openUsageDetailByTarget({ codeId, userId, redemptionId })
  }

  const toggleSubAgentExpanded = (userId: string) => {
    setExpandedSubAgentIds((prev) => ({ ...prev, [userId]: !prev[userId] }))
  }

  const focusSubAgent = (userId: string) => {
    setExpandedSubAgentIds((prev) => ({ ...prev, [userId]: true }))
    if (typeof document !== 'undefined') {
      window.setTimeout(() => {
        document.getElementById(`sub-agent-row-${userId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      }, 60)
    }
  }

  const handleToggleScreencastMode = () => {
    if (screencastCleanMode) {
      setScreencastCleanMode(false)
      notify('已退出教学录屏纯净模式，顶部与侧边栏「我的邀请码 / 发码中心」入口已恢复。', 'success')
      return
    }
    setScreencastCleanMode(true)
    notify('已开启教学录屏纯净模式，侧边栏已隐藏「我的邀请码」入口（可在个人中心随时恢复）。', 'info')
    router.push(`/${locale}/works`)
  }

  const totalPages = Math.max(1, Math.ceil(total / 20))

  return (
    <FosShell activeKey="invites" titlebarTitle="我的邀请码">
      <div className="fos-scroll">
        <div className="mx-auto w-full max-w-[1160px] space-y-6 px-6 py-6 pb-12" data-testid="invite-issuer-portal">
          {/* Header */}
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--fos-primary-text)]">
                LanmiaoTV Invite & Usage Ledger
              </p>
              <div className="mt-1 flex flex-wrap items-center gap-2.5">
                <h1 className="text-[24px] font-bold tracking-tight text-[var(--fos-text-1)]">我的邀请码与消耗统计</h1>
                {overview && !overview.canIssue ? (
                  <span className="rounded-full border border-amber-400/30 bg-amber-500/10 px-2.5 py-0.5 text-[11px] font-medium text-amber-200">
                    历史只读模式（发码权限已关闭）
                  </span>
                ) : null}
              </div>
              <p className="mt-1 text-[13px] text-[var(--fos-text-3)]">
                每位开白账号拥有 1 枚全站唯一固定邀请码（支持多人复用与自定义有效期），实时统计每位受邀注册账户的算力消耗（100 积分 = ¥1）与实付充值。
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleToggleScreencastMode}
                className="fos-btn fos-btn-ghost fos-btn-sm"
                title={screencastCleanMode ? '退出教学录屏纯净模式并恢复发码入口' : '开启教学录屏纯净模式：隐藏侧边栏邀请码入口'}
              >
                <EyeOff size={14} className="mr-1" aria-hidden="true" />
                {screencastCleanMode ? '退出录屏模式' : '教学录屏模式'}
              </button>
              <a
                href={`/api/invites/export?range=${range}`}
                className="fos-btn fos-btn-ghost fos-btn-sm"
              >
                导出 CSV
              </a>
            </div>
          </div>

          {/* Period Switcher */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex rounded-[10px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)] p-1">
              {(['month', '7d', 'today', 'all'] as RangeKey[]).map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    setRange(key)
                    setPage(1)
                  }}
                  className={`rounded-[8px] px-3 py-1 text-[12px] font-semibold transition-colors ${
                    range === key ? 'bg-[var(--fos-brand-solid)] text-on-brand' : 'text-[var(--fos-text-3)] hover:text-[var(--fos-text-1)]'
                  }`}
                >
                  {RANGE_LABELS[key]}
                </button>
              ))}
            </div>
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadData()}
              className="fos-btn fos-btn-ghost fos-btn-sm"
            >
              <AppIcon name="refresh" className={`mr-1 h-3.5 w-3.5${loading ? ' animate-spin' : ''}`} />
              刷新
            </button>
          </div>

          {screencastCleanMode ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-amber-400/30 bg-amber-500/10 px-4 py-3 text-[13px] text-amber-100">
              <span>当前处于「教学录屏纯净模式」，顶部与侧边栏的发码中心入口已隐藏。</span>
              <button
                type="button"
                onClick={() => {
                  setScreencastCleanMode(false)
                  notify('已恢复顶部与侧边栏发码入口。', 'success')
                }}
                className="fos-btn fos-btn-primary fos-btn-sm"
              >
                立即恢复导航入口
              </button>
            </div>
          ) : null}

          {error ? (
            <div className="rounded-[12px] border border-red-400/30 bg-red-500/10 px-4 py-3 text-[13px] text-red-200">
              {error}
            </div>
          ) : null}

          {/* Fixed Reusable Invite Code Card */}
          <FixedInviteCodeCard
            fixedCode={fixedCode ?? overview?.fixedCode ?? null}
            canIssue={Boolean(overview?.canIssue)}
            locale={locale}
            loading={loading}
            issuerQuota={overview?.quota ?? null}
            issuerRemainingQuota={overview?.remainingQuota ?? null}
            onUpdated={(next) => {
              setFixedCode(next)
              setOverview((prev) => (prev ? { ...prev, fixedCode: next } : prev))
              void loadData()
            }}
          />

          {/* 4 Summary Cards */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-[16px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)] p-5">
              <div className="text-[12px] text-[var(--fos-text-3)]">
                {(overview?.subAgentCount ?? 0) > 0 ? '直邀 / 团队总注册' : '累计已邀请注册'}
              </div>
              <div className="mt-2 text-[22px] font-bold tabular-nums text-[var(--fos-text-1)]">
                {overview ? `${overview.redeemedCount} 户` : '—'}
              </div>
              <div className="mt-1.5 text-[11px] text-[var(--fos-text-3)]">
                {(overview?.subAgentCount ?? 0) > 0 ? (
                  <>
                    含 <strong className="text-sky-300">{overview?.subAgentCount ?? 0}</strong> 位下级代理 · 代理再邀{' '}
                    <strong className="text-[var(--fos-text-1)]">{overview?.indirectRedeemedCount ?? 0}</strong> 户 · 团队共{' '}
                    {overview?.totalTeamRedeemedCount ?? overview?.redeemedCount ?? 0} 户
                  </>
                ) : (
                  <>
                    配额：
                    {overview?.quota === null || overview?.quota === undefined
                      ? '不限次数'
                      : `剩 ${overview.remainingQuota ?? 0} / ${overview.quota}`}
                    {(overview?.defaultBonusPoints ?? 0) > 0 ? ` · 赠 +${overview?.defaultBonusPoints} 分` : ''}
                  </>
                )}
              </div>
            </div>

            <div className="rounded-[16px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)] p-5">
              <div className="text-[12px] text-[var(--fos-text-3)]">
                {(overview?.subAgentCount ?? 0) > 0 ? '全渠道累计模型消耗' : '名下累计总消耗'}
              </div>
              <div className="mt-2 text-[22px] font-bold tabular-nums text-amber-200">
                {(overview?.totalConsumedPoints ?? 0).toLocaleString('zh-CN')} <span className="text-[12px] font-normal text-[var(--fos-text-3)]">积分</span>
              </div>
              <div className="mt-1.5 font-mono text-[11px] text-[var(--fos-text-3)]">
                {(overview?.subAgentCount ?? 0) > 0
                  ? `直邀 ${(overview?.directConsumedPoints ?? 0).toLocaleString('zh-CN')} 分 + 代理下级 ${(overview?.indirectConsumedPoints ?? 0).toLocaleString('zh-CN')} 分`
                  : `≈ ¥${(overview?.totalConsumedCny ?? 0).toFixed(2)}`}
              </div>
            </div>

            <div className="rounded-[16px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)] p-5">
              <div className="text-[12px] text-[var(--fos-text-3)]">{RANGE_LABELS[range]}新增模型消耗</div>
              <div className="mt-2 text-[22px] font-bold tabular-nums text-[var(--fos-primary-text)]">
                {(overview?.periodConsumedPoints ?? 0).toLocaleString('zh-CN')} <span className="text-[12px] font-normal text-[var(--fos-text-3)]">积分</span>
              </div>
              <div className="mt-1.5 font-mono text-[11px] text-[var(--fos-text-3)]">
                {(overview?.subAgentCount ?? 0) > 0
                  ? `直邀 ${(overview?.directPeriodConsumedPoints ?? 0).toLocaleString('zh-CN')} 分 + 代理下级 ${(overview?.indirectPeriodConsumedPoints ?? 0).toLocaleString('zh-CN')} 分`
                  : `≈ ¥${(overview?.periodConsumedCny ?? 0).toFixed(2)}`}
              </div>
            </div>

            <div className="rounded-[16px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)] p-5">
              <div className="text-[12px] text-[var(--fos-text-3)]">
                {(overview?.subAgentCount ?? 0) > 0 ? '全渠道累计实付充值' : '名下累计实付充值'}
              </div>
              <div className="mt-2 text-[22px] font-bold tabular-nums text-emerald-300">
                ¥{(overview?.totalPaidCny ?? 0).toFixed(2)}
              </div>
              <div className="mt-1.5 text-[11px] text-[var(--fos-text-3)]">
                {(overview?.subAgentCount ?? 0) > 0
                  ? `直邀 ¥${(overview?.directPaidCny ?? 0).toFixed(2)} + 代理下级 ¥${(overview?.indirectPaidCny ?? 0).toFixed(2)} · 合计余分 ${(overview?.totalRemainingPoints ?? 0).toLocaleString('zh-CN')}`
                  : `${overview?.totalPaidOrders ?? 0} 笔已结算订单 · 合计余分 ${(overview?.totalRemainingPoints ?? 0).toLocaleString('zh-CN')}`}
              </div>
            </div>
          </div>

          {/* Sub-Agent Ledgers Section (visible when any invited account has become a whitelisted sub-agent) */}
          {overview?.subAgents && overview.subAgents.length > 0 ? (
            <section
              className="space-y-3 rounded-[16px] border border-sky-400/25 bg-[var(--fos-bg-2)] p-5"
              data-testid="issuer-sub-agents-section"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="flex items-center gap-2 text-[15px] font-semibold text-[var(--fos-text-1)]">
                    下级代理账目
                    <span className="rounded-full border border-sky-400/35 bg-sky-500/15 px-2 py-0.5 text-[11px] font-medium text-sky-200">
                      {overview.subAgents.length} 位代理 · 下级共 {overview.indirectRedeemedCount ?? 0} 户
                    </span>
                  </h2>
                  <p className="mt-0.5 text-[12px] text-[var(--fos-text-3)]">
                    你邀请的账号开通发码白名单后即成为你的下级代理，此处实时汇总代理本人及其名下全部学员的模型消耗与充值账目。
                  </p>
                </div>
              </div>

              <div className="overflow-x-auto rounded-[12px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-1)]">
                <table className="w-full text-left text-[12px]">
                  <thead className="border-b border-[var(--fos-border-soft)] text-[var(--fos-text-3)]">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">下级代理账号</th>
                      <th className="px-4 py-2.5 font-medium">发码 / 招收</th>
                      <th className="px-4 py-2.5 font-medium">代理本人消耗</th>
                      <th className="px-4 py-2.5 font-medium">代理下级消耗</th>
                      <th className="px-4 py-2.5 font-medium">代理团队合计</th>
                      <th className="px-4 py-2.5 font-medium">团队充值 / 余分</th>
                      <th className="px-4 py-2.5 text-right font-medium">明细</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--fos-border-soft)]/50">
                    {overview.subAgents.map((agent) => {
                      const expanded = Boolean(expandedSubAgentIds[agent.userId])
                      const levelText = agent.depth === 1 ? '二级代理' : `${agent.depth + 1}级代理`
                      return (
                        <Fragment key={agent.userId}>
                          <tr id={`sub-agent-row-${agent.userId}`} className="hover:bg-white/[0.02]">
                            <td className="px-4 py-3">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-medium text-[var(--fos-text-1)]">{agent.nicknameMasked}</span>
                                <span className="rounded-full border border-sky-400/35 bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-200">
                                  {levelText}
                                </span>
                                <span className={`rounded-full border px-1.5 py-0.5 text-[10px] ${
                                  agent.enabled
                                    ? 'border-emerald-400/30 bg-emerald-500/10 text-emerald-300'
                                    : 'border-white/15 bg-white/5 text-white/50'
                                }`}>
                                  {agent.enabled ? '已开白' : '历史只读'}
                                </span>
                              </div>
                              <div className="mt-0.5 font-mono text-[11px] text-[var(--fos-text-4)]">
                                {agent.phoneMasked || '—'}
                                {agent.inviteCode ? ` · 核销码 ${agent.inviteCode}` : ''}
                                {agent.depth > 1 ? ` · 上级 ${agent.invitedByName}` : ''}
                              </div>
                            </td>
                            <td className="px-4 py-3 font-mono text-[var(--fos-text-2)]">
                              <div>{agent.issuedCount} 枚 · {agent.redeemedCount} 户</div>
                              {agent.downstreamUserCount > agent.redeemedCount ? (
                                <div className="text-[10px] text-[var(--fos-text-4)]">
                                  含更下级共 {agent.downstreamUserCount} 户
                                </div>
                              ) : null}
                            </td>
                            <td className="px-4 py-3 font-mono">
                              <div className="font-semibold text-[var(--fos-text-1)]">
                                {agent.ownConsumedPoints.toLocaleString('zh-CN')} 分
                              </div>
                              <div className="text-[10px] text-[var(--fos-text-4)]">
                                {RANGE_LABELS[range]} {agent.ownPeriodConsumedPoints.toLocaleString('zh-CN')} 分
                              </div>
                            </td>
                            <td className="px-4 py-3 font-mono">
                              <div className="font-semibold text-sky-300">
                                {agent.downstreamConsumedPoints.toLocaleString('zh-CN')} 分
                              </div>
                              <div className="text-[10px] text-[var(--fos-text-4)]">
                                {RANGE_LABELS[range]} {agent.downstreamPeriodConsumedPoints.toLocaleString('zh-CN')} 分
                              </div>
                            </td>
                            <td className="px-4 py-3 font-mono">
                              <div className="font-semibold text-amber-200">
                                {agent.teamConsumedPoints.toLocaleString('zh-CN')} 分
                              </div>
                              <div className="text-[10px] text-[var(--fos-text-4)]">
                                {RANGE_LABELS[range]} {agent.teamPeriodConsumedPoints.toLocaleString('zh-CN')} 分
                              </div>
                            </td>
                            <td className="px-4 py-3 font-mono">
                              <div className="font-semibold text-emerald-300">
                                ¥{agent.teamPaidCny.toFixed(2)}
                              </div>
                              <div className="text-[10px] text-[var(--fos-text-4)]">
                                余 {agent.teamRemainingPoints.toLocaleString('zh-CN')} 分
                              </div>
                            </td>
                            <td className="px-4 py-3 text-right">
                              <button
                                type="button"
                                onClick={() => toggleSubAgentExpanded(agent.userId)}
                                className="fos-btn fos-btn-soft fos-btn-sm"
                                data-testid={`toggle-sub-agent-${agent.userId}`}
                              >
                                {expanded ? '收起明细' : `展开学员 (${agent.students.length})`}
                              </button>
                            </td>
                          </tr>
                          {expanded ? (
                            <tr className="bg-white/[0.015]">
                              <td colSpan={7} className="px-4 py-3">
                                {agent.students.length === 0 ? (
                                  <div className="rounded-[10px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)] px-4 py-3 text-center text-[11px] text-[var(--fos-text-4)]">
                                    该代理暂未产生已注册学员（已发 {agent.issuedCount} 枚邀请码待核销）
                                  </div>
                                ) : (
                                  <div className="overflow-x-auto rounded-[10px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)]">
                                    <table className="w-full text-left text-[11px]">
                                      <thead className="border-b border-[var(--fos-border-soft)] text-[var(--fos-text-4)]">
                                        <tr>
                                          <th className="px-3 py-2 font-medium">邀请码 / 备注</th>
                                          <th className="px-3 py-2 font-medium">代理名下学员</th>
                                          <th className="px-3 py-2 font-medium">使用期限</th>
                                          <th className="px-3 py-2 font-medium">累计消耗 / {RANGE_LABELS[range]}</th>
                                          <th className="px-3 py-2 font-medium">累计充值 / 当前余分</th>
                                          <th className="px-3 py-2 text-right font-medium">操作</th>
                                        </tr>
                                      </thead>
                                      <tbody className="divide-y divide-[var(--fos-border-soft)]/40">
                                        {agent.students.map((st) => {
                                          const stAccessMeta = resolveStudentAccessMeta(st)
                                          return (
                                          <tr key={st.redemptionId || `${st.codeId}:${st.userId}`} className="hover:bg-white/[0.02]">
                                            <td className="px-3 py-2">
                                              <code className="font-mono font-semibold text-[var(--fos-text-1)]">{st.code}</code>
                                              {st.label ? <div className="text-[10px] text-[var(--fos-text-4)]">{st.label}</div> : null}
                                            </td>
                                            <td className="px-3 py-2">
                                              <div className="flex items-center gap-1.5">
                                                <span className="font-medium text-[var(--fos-text-1)]">{st.nicknameMasked}</span>
                                                {st.isSubAgent ? (
                                                  <span className="rounded-full border border-sky-400/35 bg-sky-500/15 px-1.5 py-0.5 text-[9px] text-sky-200">
                                                    下级代理 · 招 {st.downstreamUserCount} 户
                                                  </span>
                                                ) : null}
                                              </div>
                                              <div className="font-mono text-[10px] text-[var(--fos-text-4)]">{st.phoneMasked || '—'}</div>
                                            </td>
                                            <td className="px-3 py-2">
                                              <span className={`inline-flex rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${stAccessMeta.badgeClass}`}>
                                                {stAccessMeta.badgeText}
                                              </span>
                                              <div className="mt-0.5 font-mono text-[10px] text-[var(--fos-text-4)]">
                                                {stAccessMeta.detailText}
                                              </div>
                                            </td>
                                            <td className="px-3 py-2 font-mono">
                                              <div className="font-semibold text-amber-200">
                                                {st.totalConsumedPoints.toLocaleString('zh-CN')} 分
                                              </div>
                                              <div className="text-[10px] text-[var(--fos-text-4)]">
                                                {RANGE_LABELS[range]} {st.periodConsumedPoints.toLocaleString('zh-CN')} 分
                                                {st.downstreamConsumedPoints > 0
                                                  ? ` · 其下级 +${st.downstreamConsumedPoints.toLocaleString('zh-CN')} 分`
                                                  : ''}
                                              </div>
                                            </td>
                                            <td className="px-3 py-2 font-mono">
                                              <div className="text-emerald-300">¥{st.totalPaidCny.toFixed(2)}</div>
                                              <div className="text-[10px] text-[var(--fos-text-4)]">余 {st.remainingPoints.toLocaleString('zh-CN')} 分</div>
                                            </td>
                                            <td className="px-3 py-2 text-right">
                                              <button
                                                type="button"
                                                onClick={() => void openUsageDetailByTarget({
                                                  codeId: st.codeId,
                                                  userId: st.userId,
                                                  redemptionId: st.redemptionId,
                                                })}
                                                className="fos-btn fos-btn-ghost fos-btn-sm"
                                              >
                                                消耗明细
                                              </button>
                                            </td>
                                          </tr>
                                          )
                                        })}
                                      </tbody>
                                    </table>
                                  </div>
                                )}
                              </td>
                            </tr>
                          ) : null}
                        </Fragment>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          ) : null}

          {/* Filter & Search Bar */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {([
                  { key: 'all', label: '全部记录' },
                  { key: 'redeemed', label: `已注册 (${overview?.redeemedCount ?? 0})` },
                  ...(overview && overview.activeUnusedCount > 0
                    ? [{ key: 'active' as StatusFilter, label: `历史待核销 (${overview.activeUnusedCount})` }]
                    : []),
                  ...(overview && overview.disabledCount > 0
                    ? [{ key: 'disabled' as StatusFilter, label: `已停用 (${overview.disabledCount})` }]
                    : []),
                ] as Array<{ key: StatusFilter; label: string }>).map((tab) => (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => {
                      setStatusFilter(tab.key)
                      setPage(1)
                    }}
                    className={`rounded-[8px] border px-3 py-1.5 text-[12px] font-medium transition-colors ${
                      statusFilter === tab.key
                        ? 'border-[var(--fos-primary-border)] bg-[var(--fos-primary-soft)] text-[var(--fos-primary-text)]'
                        : 'border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)] text-[var(--fos-text-3)] hover:text-[var(--fos-text-1)]'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  setPage(1)
                  setAppliedQuery(searchQuery.trim())
                }}
                className="flex items-center gap-2"
              >
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="搜索邀请码 / 学员昵称 / 手机 / 备注"
                  className="fos-input h-8 w-[220px] text-[12px]"
                />
                <button type="submit" className="fos-btn fos-btn-ghost fos-btn-sm">
                  搜索
                </button>
              </form>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-1.5" data-testid="issuer-access-status-filters">
                {STUDENT_ACCESS_FILTER_OPTIONS.map((opt) => {
                  const countMap: Record<StudentAccessStatusFilter, number | undefined> = {
                    all: accessSummary?.totalStudents,
                    permanent: accessSummary?.permanentCount,
                    trial_active: accessSummary?.trialActiveCount,
                    expiring_soon: accessSummary?.expiringSoonCount,
                    expired: accessSummary?.expiredCount,
                    paid: accessSummary?.paidCount,
                  }
                  const count = countMap[opt.key]
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      data-testid={`access-filter-${opt.key}`}
                      onClick={() => {
                        setAccessStatusFilter(opt.key)
                        setPage(1)
                      }}
                      className={`rounded-[8px] border px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                        accessStatusFilter === opt.key
                          ? 'border-sky-400/45 bg-sky-500/15 text-sky-200'
                          : 'border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)] text-[var(--fos-text-3)] hover:text-[var(--fos-text-1)]'
                      }`}
                    >
                      {opt.label}{count !== undefined ? ` (${count})` : ''}
                    </button>
                  )
                })}
              </div>

              <div className="flex flex-wrap items-center gap-1.5" data-testid="issuer-role-filters">
                {([
                  { key: 'all', label: '全部类型' },
                  { key: 'student', label: '普通学员' },
                  {
                    key: 'sub_agent',
                    label: accessSummary ? `二级代理 (${accessSummary.subAgentCount})` : '二级代理',
                  },
                ] as const).map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    data-testid={`role-filter-${opt.key}`}
                    onClick={() => {
                      setRoleFilter(opt.key)
                      setPage(1)
                    }}
                    className={`rounded-[8px] border px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                      roleFilter === opt.key
                        ? 'border-[#e6c687]/45 bg-[#e6c687]/15 text-[#f3d99f]'
                        : 'border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)] text-[var(--fos-text-3)] hover:text-[var(--fos-text-1)]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Code <-> Account <-> Consumption Table */}
          <div className="overflow-x-auto rounded-[16px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)]">
            <table className="w-full text-left text-[12px]">
              <thead className="border-b border-[var(--fos-border-soft)] text-[var(--fos-text-3)]">
                <tr>
                  <th className="px-4 py-3 font-medium">核销邀请码</th>
                  <th className="px-4 py-3 font-medium">备注</th>
                  <th className="px-4 py-3 font-medium">状态</th>
                  <th className="px-4 py-3 font-medium">受邀注册账户</th>
                  <th className="px-4 py-3 font-medium">使用期限</th>
                  <th className="px-4 py-3 font-medium">累计消耗 / {RANGE_LABELS[range]}</th>
                  <th className="px-4 py-3 font-medium">累计充值 / 当前余分</th>
                  <th className="px-4 py-3 text-right font-medium">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--fos-border-soft)]/50">
                {loading ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-10 text-center text-[var(--fos-text-3)]">
                      正在加载邀请记录与消耗数据...
                    </td>
                  </tr>
                ) : codes.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-10 text-center text-[var(--fos-text-4)]">
                      暂无受邀注册记录，复制上方固定邀请码或专属链接分享给学员即可开始统计。
                    </td>
                  </tr>
                ) : (
                  codes.map((row) => {
                    const account = row.account ?? row.invitedAccount ?? null
                    const subAgent = row.subAgent ?? row.subTreeStats ?? null
                    const isRedeemedRow = row.status === 'redeemed' || Boolean(account)
                    const statusBadge =
                      isRedeemedRow
                        ? { text: '已注册', cls: 'border-sky-400/30 bg-sky-500/10 text-sky-300' }
                        : row.status === 'active'
                          ? { text: '可用', cls: 'border-emerald-400/30 bg-emerald-500/10 text-emerald-300' }
                          : row.status === 'expired'
                            ? { text: '已过期', cls: 'border-white/15 bg-white/5 text-white/50' }
                            : { text: '已停用', cls: 'border-white/15 bg-white/5 text-white/50' }

                    return (
                      <tr key={row.redemptionId || row.id} className="hover:bg-white/[0.02]">
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-1.5">
                            <KeyRound size={13} className="text-[#e6c687]" aria-hidden="true" />
                            <code className="font-mono text-[13px] font-semibold text-[var(--fos-text-1)]">{row.code}</code>
                          </div>
                          <div className="mt-0.5 text-[10px] text-[var(--fos-text-4)]">
                            +{row.bonusPoints} 分 · {new Date(row.redeemedAt || row.createdAt).toLocaleDateString('zh-CN')}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-[var(--fos-text-2)]">{row.label || '—'}</td>
                        <td className="px-4 py-3">
                          <span className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-medium ${statusBadge.cls}`}>
                            {statusBadge.text}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          {account ? (
                            <div>
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-medium text-[var(--fos-text-1)]">{account.nicknameMasked}</span>
                                {subAgent ? (
                                  <span className="rounded-full border border-sky-400/35 bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-200">
                                    下级代理 · 招 {subAgent.downstreamUserCount} 户
                                  </span>
                                ) : null}
                              </div>
                              <div className="font-mono text-[11px] text-[var(--fos-text-4)]">
                                {account.phoneMasked || '—'}
                              </div>
                            </div>
                          ) : (
                            <span className="text-[var(--fos-text-4)]">暂未注册</span>
                          )}
                        </td>
                        <td className="px-4 py-3" data-testid={account ? `student-access-status-${account.userId}` : undefined}>
                          {account ? (() => {
                            const accessMeta = resolveStudentAccessMeta(account)
                            return (
                              <div>
                                <span className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-medium ${accessMeta.badgeClass}`}>
                                  {accessMeta.badgeText}
                                </span>
                                <div className="mt-0.5 font-mono text-[10.5px] text-[var(--fos-text-4)]">
                                  {accessMeta.detailText}
                                </div>
                              </div>
                            )
                          })() : (
                            <span className="text-[var(--fos-text-4)]">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          {account ? (
                            <div>
                              <div className="font-mono font-semibold text-amber-200">
                                {account.totalConsumedPoints.toLocaleString('zh-CN')} 分
                              </div>
                              <div className="font-mono text-[11px] text-[var(--fos-text-4)]">
                                {RANGE_LABELS[range]} {account.periodConsumedPoints.toLocaleString('zh-CN')} 分
                              </div>
                              {subAgent ? (
                                <div className="mt-0.5 font-mono text-[11px] text-sky-300">
                                  下级 +{subAgent.downstreamConsumedPoints.toLocaleString('zh-CN')} 分 · 团队 {subAgent.teamConsumedPoints.toLocaleString('zh-CN')} 分
                                </div>
                              ) : null}
                            </div>
                          ) : (
                            <span className="text-[var(--fos-text-4)]">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          {account ? (
                            <div>
                              <div className="font-mono font-semibold text-emerald-300">
                                ¥{account.totalPaidCny.toFixed(2)}
                              </div>
                              <div className="font-mono text-[11px] text-[var(--fos-text-4)]">
                                余 {account.remainingPoints.toLocaleString('zh-CN')} 分
                              </div>
                            </div>
                          ) : (
                            <span className="text-[var(--fos-text-4)]">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right">
                          {isRedeemedRow ? (
                            <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                              {account && overview?.canIssue ? (
                                <button
                                  type="button"
                                  data-testid={`student-expiry-btn-${account.userId}`}
                                  onClick={() => setExpiryModalTarget({
                                    userId: account.userId,
                                    nicknameMasked: account.nicknameMasked,
                                    phoneMasked: account.phoneMasked,
                                    accessExpiresAt: account.accessExpiresAt ?? null,
                                    accessStatus: account.accessStatus,
                                    membershipTier: account.membershipTier,
                                  })}
                                  className="fos-btn fos-btn-ghost fos-btn-sm text-sky-300"
                                >
                                  使用期限 / 设为永久
                                </button>
                              ) : null}
                              {subAgent && account ? (
                                <button
                                  type="button"
                                  onClick={() => focusSubAgent(account.userId)}
                                  className="fos-btn fos-btn-ghost fos-btn-sm text-sky-300"
                                >
                                  代理账目
                                </button>
                              ) : null}
                              <button
                                type="button"
                                onClick={() => void openUsageDetail(row)}
                                className="fos-btn fos-btn-soft fos-btn-sm"
                              >
                                消耗明细
                              </button>
                            </div>
                          ) : row.status === 'active' ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => void handleCopyCode(row.code, true)}
                                className="fos-btn fos-btn-ghost fos-btn-sm"
                              >
                                <Copy size={12} className="mr-1" aria-hidden="true" />
                                复制链接
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleCopyCode(row.code, false)}
                                className="fos-btn fos-btn-ghost fos-btn-sm"
                              >
                                复制码
                              </button>
                              {overview?.canIssue ? (
                                <button
                                  type="button"
                                  disabled={mutatingId === row.id}
                                  onClick={() => void handleDisableCode(row)}
                                  className="fos-btn fos-btn-ghost fos-btn-sm text-rose-300"
                                >
                                  停用
                                </button>
                              ) : null}
                            </div>
                          ) : (
                            <span className="text-[11px] text-[var(--fos-text-4)]">—</span>
                          )}
                        </td>
                      </tr>
                    )
                  })
                )}
              </tbody>
            </table>
          </div>

          {totalPages > 1 ? (
            <div className="flex items-center justify-between text-[12px] text-[var(--fos-text-3)]">
              <span>共 {total} 条记录 · 第 {page} / {totalPages} 页</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="fos-btn fos-btn-ghost fos-btn-sm"
                >
                  上一页
                </button>
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="fos-btn fos-btn-ghost fos-btn-sm"
                >
                  下一页
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {/* Single Account Consumption Breakdown Modal */}
      {usageLoading || usageModal ? (
        <ViewportDialogLayer>
          <div
            className="fixed inset-0 z-[85] flex items-center justify-center overflow-y-auto bg-black/65 p-4 backdrop-blur-sm"
            role="dialog"
            aria-modal="true"
            onClick={(e) => {
              if (e.target === e.currentTarget && !usageLoading) setUsageModal(null)
            }}
          >
            <div className="my-auto max-h-[88vh] w-full max-w-[540px] overflow-y-auto rounded-[16px] border border-[var(--fos-border-strong)] bg-[var(--fos-bg-3)] p-6 shadow-2xl">
              <div className="flex items-start justify-between">
                <div>
                  <h3 className="text-[17px] font-bold text-[var(--fos-text-1)]">
                    邀请码账户消耗拆解
                  </h3>
                  {usageModal ? (
                    <p className="mt-0.5 font-mono text-[12px] text-[var(--fos-text-3)]">
                      {usageModal.code.code}
                      {usageModal.account ? ` · ${usageModal.account.nicknameMasked} (${usageModal.account.phoneMasked || '—'})` : ''}
                    </p>
                  ) : null}
                </div>
                <button
                  type="button"
                  onClick={() => setUsageModal(null)}
                  aria-label="关闭"
                  className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--fos-text-4)] hover:bg-[var(--fos-fill-mid)]"
                >
                  <AppIcon name="close" className="h-4 w-4" />
                </button>
              </div>

              {usageLoading || !usageModal ? (
                <div className="py-10 text-center text-[13px] text-[var(--fos-text-3)]">正在加载消耗明细...</div>
              ) : (
                <div className="mt-4 space-y-5">
                  {usageModal.account ? (
                    <div className="grid grid-cols-3 gap-3 rounded-[12px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-1)] p-3.5 text-center">
                      <div>
                        <div className="text-[11px] text-[var(--fos-text-4)]">累计消耗</div>
                        <div className="mt-1 font-mono text-[15px] font-bold text-amber-200">
                          {usageModal.account.totalConsumedPoints.toLocaleString('zh-CN')} 分
                        </div>
                        <div className="font-mono text-[10px] text-[var(--fos-text-4)]">
                          ¥{usageModal.account.totalConsumedCny.toFixed(2)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-[var(--fos-text-4)]">累计充值</div>
                        <div className="mt-1 font-mono text-[15px] font-bold text-emerald-300">
                          ¥{usageModal.account.totalPaidCny.toFixed(2)}
                        </div>
                        <div className="text-[10px] text-[var(--fos-text-4)]">
                          {usageModal.account.paidOrderCount} 笔订单
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-[var(--fos-text-4)]">当前余分</div>
                        <div className="mt-1 font-mono text-[15px] font-bold text-[var(--fos-text-1)]">
                          {usageModal.account.remainingPoints.toLocaleString('zh-CN')}
                        </div>
                        <div className="text-[10px] text-[var(--fos-text-4)]">100 分 = ¥1</div>
                      </div>
                    </div>
                  ) : null}

                  <div>
                    <div className="mb-2 text-[12px] font-semibold text-[var(--fos-text-2)]">按模型类别消耗拆解（不含作品隐私内容）</div>
                    {usageModal.byType.length === 0 ? (
                      <div className="rounded-[10px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-1)] px-3.5 py-4 text-center text-[12px] text-[var(--fos-text-4)]">
                        该账户暂无消耗记录
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {usageModal.byType.map((item) => (
                          <div
                            key={item.category}
                            className="flex items-center justify-between rounded-[10px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-1)] px-3.5 py-2.5 text-[12px]"
                          >
                            <span className="font-medium text-[var(--fos-text-1)]">
                              {CATEGORY_LABELS[item.category] || item.category}
                              <span className="ml-2 text-[11px] text-[var(--fos-text-4)]">{item.count} 次调用</span>
                            </span>
                            <span className="font-mono font-semibold text-amber-200">
                              {item.points.toLocaleString('zh-CN')} 分（¥{item.costCny.toFixed(2)}）
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div>
                    <div className="mb-2 text-[12px] font-semibold text-[var(--fos-text-2)]">近 14 日消耗趋势（积分）</div>
                    <div className="rounded-[10px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-1)] p-3">
                      {(() => {
                        const maxPts = Math.max(1, ...usageModal.dailyTrend.map((d) => d.points))
                        return (
                          <div className="flex h-[96px] items-end gap-1.5">
                            {usageModal.dailyTrend.map((d) => {
                              const pct = Math.max(d.points > 0 ? 8 : 2, Math.round((d.points / maxPts) * 100))
                              return (
                                <div key={d.date} className="flex flex-1 flex-col items-center gap-1" title={`${d.date}: ${d.points} 积分 (¥${d.costCny.toFixed(2)})`}>
                                  <div
                                    className={`w-full rounded-t ${d.points > 0 ? 'bg-[var(--fos-brand-solid)]' : 'bg-white/10'}`}
                                    style={{ height: `${pct}%` }}
                                  />
                                  <span className="text-[9px] text-[var(--fos-text-4)]">{d.date.slice(8)}</span>
                                </div>
                              )
                            })}
                          </div>
                        )
                      })()}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </ViewportDialogLayer>
      ) : null}

      <StudentAccessExpiryModal
        open={Boolean(expiryModalTarget)}
        target={expiryModalTarget}
        endpoint={
          expiryModalTarget
            ? `/api/invites/students/${encodeURIComponent(expiryModalTarget.userId)}/access`
            : ''
        }
        extraBody={{}}
        onClose={() => setExpiryModalTarget(null)}
        onUpdated={async () => {
          await loadData()
        }}
      />
    </FosShell>
  )
}
