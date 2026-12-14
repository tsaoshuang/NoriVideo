'use client'

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { FosShell } from '@/components/frameos/FosShell'
import { AppIcon } from '@/components/ui/icons'
import { apiFetch } from '@/lib/api-fetch'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import { notify } from '@/lib/ui/feedback'

interface OpsOverview {
  maxCommissionDepth: number
  summary: {
    totalDealers: number
    activeDealers: number
    enterpriseDealers: number
    frozenDealers: number
    bannedDealers: number
    pendingApplicationsCount: number
    pendingPayoutsCount: number
    totalAttributedGmvFen: number
    totalFrozenCny: number
    totalAvailableCny: number
    totalEarnedCny: number
    totalClawbackCny: number
    openRiskCount: number
    openP0RiskCount: number
  }
}

interface PartnerAppRow {
  id: string
  userId: string
  userName: string
  phoneMasked: string | null
  inviteCode: string | null
  membershipTier: string
  contactWechat: string | null
  channelSummary: string
  status: string
  reviewNote: string | null
  createdAt: string
}

interface OpsDealerRow {
  userId: string
  userName: string
  phoneMasked: string | null
  inviteCode: string | null
  membershipTier: string
  level: string
  status: string
  entityType: string
  companyName: string | null
  contractNo: string | null
  contractSignedAt: string | null
  parentDealerUserId: string | null
  realNameStatus: string
  realNameMasked: string | null
  freezeReason: string | null
  directLockedCustomers: number
  directGmvFen: number
  wallet: {
    frozenCny: number
    availableCny: number
    totalEarnedCny: number
    totalClawbackCny: number
  }
}

interface OpsPayoutRow {
  id: string
  payoutNo: string
  dealerUserId: string
  dealerName: string
  companyName: string | null
  realNameMasked: string | null
  entityType: string
  shanghaiTaxMonth: string
  grossCny: number
  taxCny: number
  netCny: number
  status: string
  invoiceStatus: string
  invoiceNo: string | null
  redLetterNoticeNo: string | null
  createdAt: string
}

interface OpsRiskRow {
  id: string
  dealerUserId: string | null
  dealerName: string | null
  dealerPhoneMasked: string | null
  severity: string
  ruleCode: string
  status: string
  summary: string
  reviewNote: string | null
  createdAt: string
}

interface OpsPersonalUserRow {
  id: string
  name: string
  status: string
  phoneMasked: string | null
  inviteCode: string | null
  membershipTier: string
  workspaceMode: string
  balancePoints: number
  totalSpentPoints: number
  dealer: { level: string; status: string; entityType: string } | null
  attribution: { track: string; status: string; codeSnapshot: string; totalPaidFen: number } | null
  createdAt: string
}

const INVOICE_LABELS: Record<string, string> = {
  none: '免专票',
  not_required: '免专票',
  pending: '待核验',
  verified: '已核验',
  voided_red_letter: '红冲挂账',
}

const PAYOUT_LABELS: Record<string, { text: string; cls: string }> = {
  pending: { text: '待审核', cls: 'text-amber-300' },
  approved: { text: '已批准待打款', cls: 'text-sky-300' },
  paid: { text: '已打款', cls: 'text-emerald-300' },
  rejected: { text: '已驳回退回', cls: 'text-red-300' },
}

const APP_STATUS_LABELS: Record<string, { text: string; cls: string }> = {
  pending: { text: '待审核', cls: 'text-amber-300' },
  approved: { text: '已通过', cls: 'text-emerald-300' },
  rejected: { text: '已拒绝', cls: 'text-red-300' },
}

export function OpsDistributionClient() {
  const [tab, setTab] = useState<'applications' | 'dealers' | 'payouts' | 'risk' | 'users'>('applications')
  const [overview, setOverview] = useState<OpsOverview | null>(null)
  const [applications, setApplications] = useState<PartnerAppRow[]>([])
  const [appStatusFilter, setAppStatusFilter] = useState('pending')
  const [dealers, setDealers] = useState<OpsDealerRow[]>([])
  const [dealerQuery, setDealerQuery] = useState('')
  const [payouts, setPayouts] = useState<OpsPayoutRow[]>([])
  const [payoutFilter, setPayoutFilter] = useState('all')
  const [riskEvents, setRiskEvents] = useState<OpsRiskRow[]>([])
  const [riskFilter, setRiskFilter] = useState('open')
  const [users, setUsers] = useState<OpsPersonalUserRow[]>([])
  const [userQuery, setUserQuery] = useState('')

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [actingId, setActingId] = useState('')
  const [directEnrollInput, setDirectEnrollInput] = useState('')
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({})
  const [levelDrafts, setLevelDrafts] = useState<Record<string, 'L1' | 'L2' | 'L3'>>({})

  const [contractTarget, setContractTarget] = useState<OpsDealerRow | null>(null)
  const [contractCompany, setContractCompany] = useState('')
  const [contractNo, setContractNo] = useState('')
  const [contractLevel, setContractLevel] = useState<'L2' | 'L3'>('L2')

  const [redLetterTarget, setRedLetterTarget] = useState<OpsPayoutRow | null>(null)
  const [redLetterNotice, setRedLetterNotice] = useState('')

  const reqSeqRef = useRef(0)

  const loadAll = useCallback(async () => {
    const reqId = ++reqSeqRef.current
    setLoading(true)
    try {
      const dealerParams = new URLSearchParams({ pageSize: '30', ...(dealerQuery.trim() ? { q: dealerQuery.trim() } : {}) })
      const userParams = new URLSearchParams({ pageSize: '30', ...(userQuery.trim() ? { q: userQuery.trim() } : {}) })
      const [ovRes, appRes, dRes, pRes, rRes, uRes] = await Promise.all([
        apiFetch('/api/ops/distribution/overview', { cache: 'no-store' }),
        apiFetch(`/api/ops/distribution/applications?status=${encodeURIComponent(appStatusFilter)}`, { cache: 'no-store' }),
        apiFetch(`/api/ops/distribution/dealers?${dealerParams.toString()}`, { cache: 'no-store' }),
        apiFetch(`/api/ops/distribution/payouts?status=${encodeURIComponent(payoutFilter)}`, { cache: 'no-store' }),
        apiFetch(`/api/ops/distribution/risk-events?status=${encodeURIComponent(riskFilter)}`, { cache: 'no-store' }),
        apiFetch(`/api/ops/distribution/users?${userParams.toString()}`, { cache: 'no-store' }),
      ])
      if (!ovRes.ok) throw new Error(await readApiErrorMessage(ovRes, '加载分销运营概览失败'))
      if (reqId !== reqSeqRef.current) return

      const [ovJson, appJson, dJson, pJson, rJson, uJson] = await Promise.all([
        ovRes.json() as Promise<OpsOverview>,
        appRes.ok ? (appRes.json() as Promise<{ applications: PartnerAppRow[] }>) : Promise.resolve({ applications: [] }),
        dRes.ok ? (dRes.json() as Promise<{ dealers: OpsDealerRow[] }>) : Promise.resolve({ dealers: [] }),
        pRes.ok ? (pRes.json() as Promise<{ payouts: OpsPayoutRow[] }>) : Promise.resolve({ payouts: [] }),
        rRes.ok ? (rRes.json() as Promise<{ events: OpsRiskRow[] }>) : Promise.resolve({ events: [] }),
        uRes.ok ? (uRes.json() as Promise<{ users: OpsPersonalUserRow[] }>) : Promise.resolve({ users: [] }),
      ])

      setOverview(ovJson)
      setApplications(appJson.applications || [])
      setDealers(dJson.dealers || [])
      setPayouts(pJson.payouts || [])
      setRiskEvents(rJson.events || [])
      setUsers(uJson.users || [])
      setError('')
    } catch (err) {
      if (reqId !== reqSeqRef.current) return
      setError(err instanceof Error ? err.message : '加载数据失败')
    } finally {
      if (reqId === reqSeqRef.current) setLoading(false)
    }
  }, [appStatusFilter, dealerQuery, payoutFilter, riskFilter, userQuery])

  useEffect(() => {
    const timer = window.setTimeout(() => { void loadAll() }, 180)
    return () => window.clearTimeout(timer)
  }, [loadAll])

  const reviewApplication = async (applicationId: string, decision: 'approve' | 'reject') => {
    setActingId(applicationId)
    try {
      const res = await apiFetch('/api/ops/distribution/applications', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ applicationId, decision, reviewNote: reviewNotes[applicationId]?.trim() || undefined }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '审核失败'))
      notify(decision === 'approve' ? '已通过申请并自动原位升级其分享码' : '已拒绝该合作申请', 'success')
      await loadAll()
    } catch (err) {
      notify(err instanceof Error ? err.message : '操作失败', 'error')
    } finally {
      setActingId('')
    }
  }

  const directEnrollDealer = async (event: FormEvent) => {
    event.preventDefault()
    if (!directEnrollInput.trim()) return
    setActingId('direct_enroll')
    try {
      const res = await apiFetch('/api/ops/distribution/dealers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: directEnrollInput.trim() }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '开通失败'))
      setDirectEnrollInput('')
      notify('已为该账号开通分销推广资格（原分享码已升级）', 'success')
      await loadAll()
    } catch (err) {
      notify(err instanceof Error ? err.message : '开通失败', 'error')
    } finally {
      setActingId('')
    }
  }

  const mutateDealer = async (userId: string, body: Record<string, unknown>) => {
    setActingId(userId)
    try {
      const res = await apiFetch(`/api/ops/distribution/dealers/${encodeURIComponent(userId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '操作失败'))
      notify('分销商状态已更新', 'success')
      setContractTarget(null)
      await loadAll()
    } catch (err) {
      notify(err instanceof Error ? err.message : '操作失败', 'error')
    } finally {
      setActingId('')
    }
  }

  const mutatePayout = async (payoutId: string, action: string, extra?: Record<string, unknown>) => {
    setActingId(payoutId)
    try {
      const res = await apiFetch('/api/ops/distribution/payouts', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payoutId, action, ...extra }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '提现审批操作失败'))
      notify('提现状态已更新', 'success')
      setRedLetterTarget(null)
      await loadAll()
    } catch (err) {
      notify(err instanceof Error ? err.message : '操作失败', 'error')
    } finally {
      setActingId('')
    }
  }

  const mutateRisk = async (eventId: string, decision: 'approve' | 'reject' | 'dismiss') => {
    setActingId(eventId)
    try {
      const res = await apiFetch(`/api/ops/distribution/risk-events/${encodeURIComponent(eventId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision, reviewNote: reviewNotes[eventId]?.trim() || undefined }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '风控处理失败'))
      notify('风控事件已处置', 'success')
      await loadAll()
    } catch (err) {
      notify(err instanceof Error ? err.message : '操作失败', 'error')
    } finally {
      setActingId('')
    }
  }

  const summary = overview?.summary

  return (
    <FosShell activeKey="ops">
      <div className="mx-auto max-w-[1240px] space-y-6 px-6 py-8">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-5">
          <div>
            <div className="inline-flex items-center gap-2 rounded-full border border-indigo-400/25 bg-indigo-500/10 px-2.5 py-0.5 text-[11px] font-medium text-indigo-300">
              <AppIcon name="badgeCheck" className="h-3.5 w-3.5" />
              独立分销运营域 · 零自审隔离
            </div>
            <h1 className="mt-2 text-[22px] font-bold tracking-tight text-white">分销运营审核工作台</h1>
            <p className="mt-1 text-[13px] text-white/60">
              审核独立讲师合作申请、签署一级渠道机构合同、复核提现打款与风控事件，全部操作自动写入审计日志。
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadAll()}
            disabled={loading}
            className="fos-btn fos-btn-ghost fos-btn-sm"
          >
            <AppIcon name="refresh" className={`mr-1.5 h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新
          </button>
        </header>

        {error ? (
          <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-[13px] text-red-200">{error}</div>
        ) : null}

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          <div className="rounded-xl border border-white/10 bg-[#121622] p-4">
            <div className="text-[11px] text-white/55">待审合作申请</div>
            <div className="mt-1.5 text-[22px] font-bold text-amber-300 tabular-nums">{summary?.pendingApplicationsCount ?? 0}</div>
          </div>
          <div className="rounded-xl border border-white/10 bg-[#121622] p-4">
            <div className="text-[11px] text-white/55">活跃分销商 / 一级机构</div>
            <div className="mt-1.5 text-[22px] font-bold text-white tabular-nums">
              {summary?.activeDealers ?? 0} <span className="text-[14px] text-white/50">/ {summary?.enterpriseDealers ?? 0}</span>
            </div>
          </div>
          <div className="rounded-xl border border-white/10 bg-[#121622] p-4">
            <div className="text-[11px] text-white/55">待处理提现单</div>
            <div className="mt-1.5 text-[22px] font-bold text-sky-300 tabular-nums">{summary?.pendingPayoutsCount ?? 0}</div>
          </div>
          <div className="rounded-xl border border-white/10 bg-[#121622] p-4">
            <div className="text-[11px] text-white/55">锁定归因 GMV</div>
            <div className="mt-1.5 text-[22px] font-bold text-emerald-300 tabular-nums">
              ¥{((summary?.totalAttributedGmvFen ?? 0) / 100).toFixed(2)}
            </div>
          </div>
          <div className="rounded-xl border border-white/10 bg-[#121622] p-4">
            <div className="text-[11px] text-white/55">待审风控告警</div>
            <div className="mt-1.5 text-[22px] font-bold text-rose-300 tabular-nums">
              {summary?.openRiskCount ?? 0}
            </div>
          </div>
        </div>

        <nav className="flex flex-wrap gap-2 border-b border-white/10 pb-3">
          {([
            ['applications', `合作申请审核 (${summary?.pendingApplicationsCount ?? 0})`],
            ['dealers', `分销商与机构签约 (${summary?.totalDealers ?? 0})`],
            ['payouts', `提现与专票打款 (${summary?.pendingPayoutsCount ?? 0})`],
            ['risk', `风控复核 (${summary?.openRiskCount ?? 0})`],
            ['users', '个人学员查询'],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`rounded-lg px-3.5 py-2 text-[13px] font-medium transition ${
                tab === key
                  ? 'bg-indigo-500/20 text-indigo-200 border border-indigo-400/35'
                  : 'border border-white/10 bg-white/[0.03] text-white/65 hover:text-white'
              }`}
            >
              {label}
            </button>
          ))}
        </nav>

        {tab === 'applications' ? (
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <select value={appStatusFilter} onChange={(e) => setAppStatusFilter(e.target.value)} className="fos-input w-auto py-1.5 text-[12px]">
                <option value="pending">待审核</option>
                <option value="approved">已通过</option>
                <option value="rejected">已拒绝</option>
                <option value="all">全部申请</option>
              </select>
            </div>
            <div className="overflow-x-auto rounded-xl border border-white/10 bg-[#121622]">
              <table className="w-full text-left text-[12px]">
                <thead className="border-b border-white/10 text-white/55">
                  <tr>
                    <th className="px-4 py-3">申请账号</th>
                    <th className="px-4 py-3">联系微信</th>
                    <th className="px-4 py-3">教学/课程渠道说明</th>
                    <th className="px-4 py-3">状态 / 时间</th>
                    <th className="px-4 py-3 text-right">审核操作</th>
                  </tr>
                </thead>
                <tbody>
                  {applications.length === 0 ? (
                    <tr><td colSpan={5} className="px-4 py-10 text-center text-white/45">当前筛选下暂无合作申请</td></tr>
                  ) : applications.map((app) => (
                    <tr key={app.id} className="border-b border-white/5">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-white">{app.userName}</div>
                        <div className="font-mono text-[11px] text-white/50">{app.phoneMasked || app.userId.slice(0, 10)} · {app.inviteCode || '-'}</div>
                      </td>
                      <td className="px-4 py-3 text-white/80">{app.contactWechat || '-'}</td>
                      <td className="px-4 py-3 max-w-[360px] text-white/80">{app.channelSummary}</td>
                      <td className="px-4 py-3">
                        <div className={APP_STATUS_LABELS[app.status]?.cls || 'text-white/60'}>
                          {APP_STATUS_LABELS[app.status]?.text || app.status}
                        </div>
                        <div className="text-[11px] text-white/45">{new Date(app.createdAt).toLocaleString('zh-CN')}</div>
                      </td>
                      <td className="px-4 py-3">
                        {app.status === 'pending' ? (
                          <div className="flex flex-wrap items-center justify-end gap-1.5">
                            <input
                              type="text"
                              value={reviewNotes[app.id] || ''}
                              onChange={(e) => setReviewNotes((prev) => ({ ...prev, [app.id]: e.target.value }))}
                              placeholder="审核备注（可选）"
                              className="fos-input w-[130px] py-1 text-[11px]"
                            />
                            <button
                              type="button"
                              disabled={actingId === app.id}
                              onClick={() => void reviewApplication(app.id, 'approve')}
                              className="fos-btn fos-btn-ghost fos-btn-sm text-emerald-300"
                            >
                              通过开通
                            </button>
                            <button
                              type="button"
                              disabled={actingId === app.id}
                              onClick={() => void reviewApplication(app.id, 'reject')}
                              className="fos-btn fos-btn-ghost fos-btn-sm text-red-300"
                            >
                              拒绝
                            </button>
                          </div>
                        ) : (
                          <div className="text-right text-[11px] text-white/50">{app.reviewNote || '已处理'}</div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ) : null}

        {tab === 'dealers' ? (
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <input
                type="text"
                value={dealerQuery}
                onChange={(e) => setDealerQuery(e.target.value)}
                placeholder="搜用户名 / 分享码 / 公司名 / 合同号"
                className="fos-input w-[280px] py-1.5 text-[12px]"
              />
              <form onSubmit={(e) => void directEnrollDealer(e)} className="flex items-center gap-2">
                <input
                  type="text"
                  value={directEnrollInput}
                  onChange={(e) => setDirectEnrollInput(e.target.value)}
                  placeholder="直接开通：用户名 / 分享码 / ID"
                  className="fos-input w-[220px] py-1.5 text-[12px]"
                />
                <button type="submit" disabled={actingId === 'direct_enroll' || !directEnrollInput.trim()} className="fos-btn fos-btn-primary fos-btn-sm">
                  开通推广资格
                </button>
              </form>
            </div>
            <div className="overflow-x-auto rounded-xl border border-white/10 bg-[#121622]">
              <table className="w-full text-left text-[12px]">
                <thead className="border-b border-white/10 text-white/55">
                  <tr>
                    <th className="px-4 py-3">分销商 / 机构主体</th>
                    <th className="px-4 py-3">等级 / 状态</th>
                    <th className="px-4 py-3">锁定学员 / GMV</th>
                    <th className="px-4 py-3">保护期 / 可提现</th>
                    <th className="px-4 py-3 text-right">治理操作</th>
                  </tr>
                </thead>
                <tbody>
                  {dealers.length === 0 ? (
                    <tr><td colSpan={5} className="px-4 py-10 text-center text-white/45">暂无分销商数据</td></tr>
                  ) : dealers.map((d) => (
                    <tr key={d.userId} className="border-b border-white/5">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-white">{d.userName} <span className="font-mono text-[11px] text-indigo-300">{d.inviteCode || ''}</span></div>
                        <div className="text-[11px] text-white/50">
                          {d.entityType === 'enterprise' && d.contractSignedAt
                            ? `一级机构：${d.companyName || '-'} · ${d.contractNo}`
                            : '个人讲师/分销商'}
                          {d.parentDealerUserId ? ' · 归属一级机构（二级分销商）' : ''}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1.5">
                          <select
                            value={levelDrafts[d.userId] ?? (d.level as 'L1' | 'L2' | 'L3')}
                            disabled={actingId === d.userId || d.status === 'banned'}
                            onChange={(e) => setLevelDrafts((prev) => ({ ...prev, [d.userId]: e.target.value as 'L1' | 'L2' | 'L3' }))}
                            className="fos-input w-auto py-0.5 font-mono text-[11px]"
                          >
                            <option value="L1">L1</option>
                            <option value="L2">L2</option>
                            <option value="L3">L3</option>
                          </select>
                          {(levelDrafts[d.userId] ?? d.level) !== d.level ? (
                            <button
                              type="button"
                              disabled={actingId === d.userId}
                              onClick={() => void mutateDealer(d.userId, { action: 'set_level', level: levelDrafts[d.userId] })}
                              className="fos-btn fos-btn-soft fos-btn-sm"
                            >
                              保存
                            </button>
                          ) : null}
                          <span className={d.status === 'active' ? 'text-emerald-300' : d.status === 'frozen' ? 'text-amber-300' : 'text-red-300'}>
                            {d.status === 'active' ? '正常' : d.status === 'frozen' ? '已冻结' : '已封禁'}
                          </span>
                        </div>
                      </td>
                      <td className="px-4 py-3 tabular-nums">{d.directLockedCustomers} 人 · ¥{(d.directGmvFen / 100).toFixed(2)}</td>
                      <td className="px-4 py-3 tabular-nums">
                        <span className="text-amber-300">¥{d.wallet.frozenCny.toFixed(2)}</span> / <span className="text-emerald-300">¥{d.wallet.availableCny.toFixed(2)}</span>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap justify-end gap-1.5">
                          {!d.parentDealerUserId && d.status !== 'banned' ? (
                            <button
                              type="button"
                              onClick={() => {
                                setContractTarget(d)
                                setContractCompany(d.companyName || '')
                                setContractNo(d.contractNo || '')
                                setContractLevel(d.level === 'L3' ? 'L3' : 'L2')
                              }}
                              className="fos-btn fos-btn-ghost fos-btn-sm"
                            >
                              签约一级机构
                            </button>
                          ) : null}
                          {d.status === 'active' ? (
                            <button
                              type="button"
                              disabled={actingId === d.userId}
                              onClick={() => void mutateDealer(d.userId, { action: 'freeze', freezeReason: '运营巡检冻结' })}
                              className="fos-btn fos-btn-ghost fos-btn-sm text-amber-300"
                            >
                              冻结
                            </button>
                          ) : d.status === 'frozen' ? (
                            <button
                              type="button"
                              disabled={actingId === d.userId}
                              onClick={() => void mutateDealer(d.userId, { action: 'unfreeze' })}
                              className="fos-btn fos-btn-ghost fos-btn-sm text-emerald-300"
                            >
                              解冻
                            </button>
                          ) : null}
                          {d.status !== 'banned' ? (
                            <button
                              type="button"
                              disabled={actingId === d.userId}
                              onClick={() => void mutateDealer(d.userId, { action: 'ban', freezeReason: '严重违规作弊封禁并作废待结算佣金' })}
                              className="fos-btn fos-btn-ghost fos-btn-sm text-red-300"
                            >
                              封禁
                            </button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ) : null}

        {tab === 'payouts' ? (
          <section className="space-y-3">
            <select value={payoutFilter} onChange={(e) => setPayoutFilter(e.target.value)} className="fos-input w-auto py-1.5 text-[12px]">
              <option value="all">全部提现单</option>
              <option value="pending">待审核</option>
              <option value="approved">已批准待打款</option>
              <option value="paid">已打款</option>
              <option value="rejected">已驳回</option>
            </select>
            <div className="overflow-x-auto rounded-xl border border-white/10 bg-[#121622]">
              <table className="w-full text-left text-[12px]">
                <thead className="border-b border-white/10 text-white/55">
                  <tr>
                    <th className="px-4 py-3">提现单号 / 主体</th>
                    <th className="px-4 py-3">申报月份</th>
                    <th className="px-4 py-3">税前 / 代扣 / 实发</th>
                    <th className="px-4 py-3">状态 / 专票</th>
                    <th className="px-4 py-3 text-right">打款操作</th>
                  </tr>
                </thead>
                <tbody>
                  {payouts.length === 0 ? (
                    <tr><td colSpan={5} className="px-4 py-10 text-center text-white/45">暂无提现申请</td></tr>
                  ) : payouts.map((p) => (
                    <tr key={p.id} className="border-b border-white/5">
                      <td className="px-4 py-3">
                        <div className="font-mono text-white">{p.payoutNo}</div>
                        <div className="text-[11px] text-white/50">{p.dealerName}{p.companyName ? ` · ${p.companyName}` : ''}</div>
                      </td>
                      <td className="px-4 py-3">{p.shanghaiTaxMonth}</td>
                      <td className="px-4 py-3 tabular-nums">
                        ¥{p.grossCny.toFixed(2)} / <span className="text-amber-300">-¥{p.taxCny.toFixed(2)}</span> / <strong className="text-emerald-300">¥{p.netCny.toFixed(2)}</strong>
                      </td>
                      <td className="px-4 py-3 text-[11px]">
                        <div className={PAYOUT_LABELS[p.status]?.cls || ''}>{PAYOUT_LABELS[p.status]?.text || p.status}</div>
                        {p.entityType === 'enterprise' ? (
                          <div className="text-white/55">专票：{p.invoiceNo || '-'}（{INVOICE_LABELS[p.invoiceStatus] || p.invoiceStatus}）</div>
                        ) : null}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap justify-end gap-1.5">
                          {p.status === 'pending' ? (
                            <button type="button" disabled={actingId === p.id} onClick={() => void mutatePayout(p.id, 'approve')} className="fos-btn fos-btn-ghost fos-btn-sm">批准</button>
                          ) : null}
                          {p.status === 'pending' || p.status === 'approved' ? (
                            <>
                              <button type="button" disabled={actingId === p.id} onClick={() => void mutatePayout(p.id, 'mark_paid')} className="fos-btn fos-btn-ghost fos-btn-sm text-emerald-300">标记已打款</button>
                              <button type="button" disabled={actingId === p.id} onClick={() => void mutatePayout(p.id, 'reject', { rejectReason: '财务复核驳回' })} className="fos-btn fos-btn-ghost fos-btn-sm text-red-300">驳回</button>
                            </>
                          ) : null}
                          {p.entityType === 'enterprise' && p.invoiceStatus === 'pending' ? (
                            <button type="button" disabled={actingId === p.id} onClick={() => void mutatePayout(p.id, 'verify_invoice')} className="fos-btn fos-btn-ghost fos-btn-sm text-sky-300">核验专票</button>
                          ) : null}
                          {p.entityType === 'enterprise' && p.invoiceStatus !== 'voided_red_letter' ? (
                            <button type="button" disabled={actingId === p.id} onClick={() => { setRedLetterNotice(''); setRedLetterTarget(p) }} className="fos-btn fos-btn-ghost fos-btn-sm text-red-300">发票异常挂账</button>
                          ) : null}
                          {p.invoiceStatus === 'voided_red_letter' ? (
                            <button type="button" disabled={actingId === p.id} onClick={() => void mutatePayout(p.id, 'resolve_invoice_hold')} className="fos-btn fos-btn-ghost fos-btn-sm text-emerald-300">解除挂账</button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ) : null}

        {tab === 'risk' ? (
          <section className="space-y-3">
            <select value={riskFilter} onChange={(e) => setRiskFilter(e.target.value)} className="fos-input w-auto py-1.5 text-[12px]">
              <option value="open">待复核</option>
              <option value="approved">已放行</option>
              <option value="rejected">已驳回</option>
              <option value="all">全部风控</option>
            </select>
            <div className="overflow-x-auto rounded-xl border border-white/10 bg-[#121622]">
              <table className="w-full text-left text-[12px]">
                <thead className="border-b border-white/10 text-white/55">
                  <tr>
                    <th className="px-4 py-3">级别 / 规则</th>
                    <th className="px-4 py-3">关联分销商</th>
                    <th className="px-4 py-3">风控说明</th>
                    <th className="px-4 py-3 text-right">审核操作</th>
                  </tr>
                </thead>
                <tbody>
                  {riskEvents.length === 0 ? (
                    <tr><td colSpan={4} className="px-4 py-10 text-center text-white/45">暂无风控记录</td></tr>
                  ) : riskEvents.map((ev) => (
                    <tr key={ev.id} className="border-b border-white/5">
                      <td className="px-4 py-3">
                        <span className={`mr-1.5 rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${ev.severity === 'P0' ? 'bg-red-500/20 text-red-300' : 'bg-amber-500/20 text-amber-300'}`}>{ev.severity}</span>
                        <span className="font-mono text-[11px] text-white/80">{ev.ruleCode}</span>
                      </td>
                      <td className="px-4 py-3">{ev.dealerName || '-'}</td>
                      <td className="px-4 py-3 max-w-[400px] text-white/75">{ev.summary}</td>
                      <td className="px-4 py-3">
                        {ev.status === 'open' ? (
                          <div className="flex justify-end gap-1.5">
                            <button type="button" disabled={actingId === ev.id} onClick={() => void mutateRisk(ev.id, 'approve')} className="fos-btn fos-btn-ghost fos-btn-sm text-emerald-300">放行入账</button>
                            <button type="button" disabled={actingId === ev.id} onClick={() => void mutateRisk(ev.id, 'reject')} className="fos-btn fos-btn-ghost fos-btn-sm text-red-300">驳回作废</button>
                          </div>
                        ) : (
                          <div className="text-right text-[11px] text-white/50">{ev.reviewNote || ev.status}</div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ) : null}

        {tab === 'users' ? (
          <section className="space-y-3">
            <input
              type="text"
              value={userQuery}
              onChange={(e) => setUserQuery(e.target.value)}
              placeholder="搜个人学员用户名 / 掩码手机号 / 分享码"
              className="fos-input w-[300px] py-1.5 text-[12px]"
            />
            <div className="overflow-x-auto rounded-xl border border-white/10 bg-[#121622]">
              <table className="w-full text-left text-[12px]">
                <thead className="border-b border-white/10 text-white/55">
                  <tr>
                    <th className="px-4 py-3">学员账号</th>
                    <th className="px-4 py-3">分享码 / 会员</th>
                    <th className="px-4 py-3">剩余 / 累计消耗积分</th>
                    <th className="px-4 py-3">归因来源</th>
                    <th className="px-4 py-3">注册时间</th>
                  </tr>
                </thead>
                <tbody>
                  {users.length === 0 ? (
                    <tr><td colSpan={5} className="px-4 py-10 text-center text-white/45">暂无个人学员记录</td></tr>
                  ) : users.map((u) => (
                    <tr key={u.id} className="border-b border-white/5">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-white">{u.name}</div>
                        <div className="text-[11px] text-white/50">{u.phoneMasked || u.id.slice(0, 10)}</div>
                      </td>
                      <td className="px-4 py-3">
                        <span className="font-mono text-indigo-300">{u.inviteCode || '-'}</span>
                        <span className="ml-2 text-white/60">{u.membershipTier}</span>
                      </td>
                      <td className="px-4 py-3 tabular-nums">{u.balancePoints} / {u.totalSpentPoints}</td>
                      <td className="px-4 py-3 text-[11px] text-white/65">
                        {u.attribution ? `${u.attribution.codeSnapshot} (${u.attribution.status})` : '自然注册'}
                      </td>
                      <td className="px-4 py-3 text-[11px] text-white/50">{new Date(u.createdAt).toLocaleString('zh-CN')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ) : null}

        {contractTarget ? (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4" role="dialog" aria-modal="true">
            <form
              onSubmit={(e) => {
                e.preventDefault()
                void mutateDealer(contractTarget.userId, {
                  action: 'sign_enterprise_contract',
                  companyName: contractCompany,
                  contractNo,
                  level: contractLevel,
                })
              }}
              className="w-full max-w-[440px] space-y-4 rounded-2xl border border-white/15 bg-[#121622] p-6"
            >
              <h3 className="text-[16px] font-bold text-white">签署一级渠道机构合同</h3>
              <p className="text-[12px] text-white/60">
                签署后账号 <strong>{contractTarget.userName}</strong> 将获得 <code className="font-mono text-white">P-</code> 渠道邀请码与培训服务津贴权限。
              </p>
              <label className="block space-y-1 text-[12px]">
                <span className="text-white/70">机构/公司工商全称</span>
                <input type="text" required value={contractCompany} onChange={(e) => setContractCompany(e.target.value)} className="fos-input w-full" />
              </label>
              <label className="block space-y-1 text-[12px]">
                <span className="text-white/70">合作协议编号</span>
                <input type="text" required value={contractNo} onChange={(e) => setContractNo(e.target.value)} placeholder="LM-ENT-2026-001" className="fos-input w-full font-mono" />
              </label>
              <label className="block space-y-1 text-[12px]">
                <span className="text-white/70">起始等级</span>
                <select value={contractLevel} onChange={(e) => setContractLevel(e.target.value as 'L2' | 'L3')} className="fos-input w-full">
                  <option value="L2">L2 认证渠道机构</option>
                  <option value="L3">L3 战略渠道机构</option>
                </select>
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setContractTarget(null)} className="fos-btn fos-btn-ghost fos-btn-sm">取消</button>
                <button type="submit" disabled={Boolean(actingId)} className="fos-btn fos-btn-primary fos-btn-sm">确认签署</button>
              </div>
            </form>
          </div>
        ) : null}

        {redLetterTarget ? (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4" role="dialog" aria-modal="true">
            <form
              onSubmit={(e) => {
                e.preventDefault()
                void mutatePayout(redLetterTarget.id, 'void_red_letter', { redLetterNoticeNo: redLetterNotice.trim() })
              }}
              className="w-full max-w-[420px] space-y-4 rounded-2xl border border-red-400/25 bg-[#121622] p-6"
            >
              <h3 className="text-[16px] font-bold text-red-300">专票异常挂账</h3>
              <label className="block space-y-1 text-[12px]">
                <span className="text-white/70">红字通知单编号</span>
                <input type="text" required value={redLetterNotice} onChange={(e) => setRedLetterNotice(e.target.value)} className="fos-input w-full font-mono" />
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setRedLetterTarget(null)} className="fos-btn fos-btn-ghost fos-btn-sm">取消</button>
                <button type="submit" disabled={Boolean(actingId)} className="fos-btn fos-btn-primary fos-btn-sm">确认挂账</button>
              </div>
            </form>
          </div>
        ) : null}
      </div>
    </FosShell>
  )
}
