'use client'

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import {
  AdminAlert,
  AdminLoading,
  AdminMetric,
  AdminSearch,
  PlatformAdminShell,
} from '@/components/admin/PlatformAdminShell'
import { AppIcon } from '@/components/ui/icons'
import { apiFetch } from '@/lib/api-fetch'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import { notify } from '@/lib/ui/feedback'

interface DistributionOverview {
  maxCommissionDepth: number
  summary: {
    totalDealers: number
    activeDealers: number
    enterpriseDealers: number
    frozenDealers: number
    bannedDealers: number
    totalAttributedGmvFen: number
    totalFrozenCny: number
    totalAvailableCny: number
    totalEarnedCny: number
    totalClawbackCny: number
    openRiskCount: number
    openP0RiskCount: number
  }
}

interface AdminDealerRow {
  userId: string
  userName: string
  phoneMasked: string | null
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

interface AdminRiskEventRow {
  id: string
  dealerUserId: string | null
  dealerName: string | null
  dealerPhoneMasked: string | null
  referredUserId: string | null
  orderId: string | null
  ledgerId: string | null
  severity: string
  ruleCode: string
  status: string
  summary: string
  reviewNote: string | null
  createdAt: string
}

interface AdminPayoutRow {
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

const RISK_STATUS_LABELS: Record<string, { text: string; cls: string }> = {
  open: { text: '待人工审理', cls: 'text-amber-300' },
  approved: { text: '已放行入账', cls: 'text-emerald-300' },
  rejected: { text: '已驳回作废', cls: 'text-red-300' },
  dismissed: { text: '已忽略', cls: 'text-white/50' },
}

const PAYOUT_STATUS_LABELS: Record<string, { text: string; cls: string }> = {
  pending: { text: '待审核', cls: 'text-amber-300' },
  approved: { text: '已批准待打款', cls: 'text-sky-300' },
  paid: { text: '已打款', cls: 'text-emerald-300' },
  rejected: { text: '已驳回退回', cls: 'text-red-300' },
}

const INVOICE_STATUS_LABELS: Record<string, string> = {
  not_required: '免专票',
  pending: '待核验',
  verified: '已核验',
  voided_red_letter: '红冲挂账',
}

const ENTITY_TYPE_LABELS: Record<string, string> = {
  individual: '个人劳务',
  enterprise: '签约企业/MCN',
}

export function PlatformAdminDistributionClient() {
  const [tab, setTab] = useState<'dealers' | 'risk' | 'payouts'>('dealers')
  const [overview, setOverview] = useState<DistributionOverview | null>(null)
  const [dealers, setDealers] = useState<AdminDealerRow[]>([])
  const [dealerTotal, setDealerTotal] = useState(0)
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [entityFilter, setEntityFilter] = useState('all')
  const [riskEvents, setRiskEvents] = useState<AdminRiskEventRow[]>([])
  const [riskStatusFilter, setRiskStatusFilter] = useState('open')
  const [payouts, setPayouts] = useState<AdminPayoutRow[]>([])
  const [payoutStatusFilter, setPayoutStatusFilter] = useState('all')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [actingId, setActingId] = useState('')
  const reqSeqRef = useRef(0)

  // Sign enterprise contract dialog state
  const [contractTarget, setContractTarget] = useState<AdminDealerRow | null>(null)
  const [contractCompany, setContractCompany] = useState('')
  const [contractNo, setContractNo] = useState('')
  const [contractLevel, setContractLevel] = useState<'L2' | 'L3'>('L2')

  // Inline level drafts, freeze/ban/red-letter modals, and risk review notes
  const [levelDrafts, setLevelDrafts] = useState<Record<string, 'L1' | 'L2' | 'L3'>>({})
  const [freezeTarget, setFreezeTarget] = useState<AdminDealerRow | null>(null)
  const [freezeReason, setFreezeReason] = useState('后台人工巡检冻结')
  const [banTarget, setBanTarget] = useState<AdminDealerRow | null>(null)
  const [banReason, setBanReason] = useState('严重违规刷单/劫持，永久封禁并作废待结算佣金')
  const [redLetterTarget, setRedLetterTarget] = useState<AdminPayoutRow | null>(null)
  const [redLetterNotice, setRedLetterNotice] = useState('')
  const [riskNotes, setRiskNotes] = useState<Record<string, string>>({})

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search.trim())
    }, 250)
    return () => window.clearTimeout(timer)
  }, [search])

  const loadAll = useCallback(async () => {
    const reqId = ++reqSeqRef.current
    setLoading(true)
    try {
      const dealerParams = new URLSearchParams({
        pageSize: '30',
        ...(statusFilter !== 'all' ? { status: statusFilter } : {}),
        ...(entityFilter !== 'all' ? { entityType: entityFilter } : {}),
        ...(debouncedSearch ? { q: debouncedSearch } : {}),
      })
      const [ovRes, dRes, rRes, pRes] = await Promise.all([
        apiFetch('/api/admin/distribution/overview', { cache: 'no-store' }),
        apiFetch(`/api/admin/distribution/dealers?${dealerParams.toString()}`, { cache: 'no-store' }),
        apiFetch(`/api/admin/distribution/risk-events?status=${encodeURIComponent(riskStatusFilter)}`, { cache: 'no-store' }),
        apiFetch(`/api/admin/distribution/payouts?status=${encodeURIComponent(payoutStatusFilter)}`, { cache: 'no-store' }),
      ])
      if (!ovRes.ok) throw new Error(await readApiErrorMessage(ovRes, '加载分销概览失败'))
      if (!dRes.ok) throw new Error(await readApiErrorMessage(dRes, '加载推广官列表失败'))
      if (!rRes.ok) throw new Error(await readApiErrorMessage(rRes, '加载风控事件失败'))
      if (reqId !== reqSeqRef.current) return

      const ovJson = (await ovRes.json()) as DistributionOverview
      const dJson = (await dRes.json()) as { dealers: AdminDealerRow[]; total: number }
      const rJson = (await rRes.json()) as { events: AdminRiskEventRow[] }
      const pJson = pRes.ok ? ((await pRes.json()) as { payouts: AdminPayoutRow[] }) : { payouts: [] }

      setOverview(ovJson)
      setDealers(dJson.dealers)
      setDealerTotal(dJson.total)
      setRiskEvents(rJson.events)
      setPayouts(pJson.payouts || [])
      setError('')
    } catch (err) {
      if (reqId !== reqSeqRef.current) return
      setError(err instanceof Error ? err.message : '加载分销运营数据失败')
    } finally {
      if (reqId === reqSeqRef.current) {
        setLoading(false)
      }
    }
  }, [statusFilter, entityFilter, debouncedSearch, riskStatusFilter, payoutStatusFilter])

  const mutatePayout = async (payoutId: string, action: string, extra?: Record<string, unknown>) => {
    setActingId(payoutId)
    try {
      const res = await apiFetch('/api/admin/distribution/payouts', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payoutId, action, ...extra }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '提现审批操作失败'))
      notify('提现 / 发票状态已更新', 'success')
      await loadAll()
    } catch (err) {
      notify(err instanceof Error ? err.message : '操作失败', 'error')
    } finally {
      setActingId('')
    }
  }

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  useEffect(() => {
    if (!contractTarget && !freezeTarget && !banTarget && !redLetterTarget) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || actingId) return
      if (redLetterTarget) setRedLetterTarget(null)
      else if (banTarget) setBanTarget(null)
      else if (freezeTarget) setFreezeTarget(null)
      else if (contractTarget) setContractTarget(null)
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [contractTarget, freezeTarget, banTarget, redLetterTarget, actingId])

  const mutateDealer = async (userId: string, body: Record<string, unknown>) => {
    setActingId(userId)
    try {
      const res = await apiFetch(`/api/admin/distribution/dealers/${encodeURIComponent(userId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '操作失败'))
      notify('推广官状态已更新', 'success')
      if (body.action === 'set_level') {
        setLevelDrafts((prev) => {
          const next = { ...prev }
          delete next[userId]
          return next
        })
      }
      setContractTarget(null)
      setFreezeTarget(null)
      setBanTarget(null)
      await loadAll()
    } catch (err) {
      notify(err instanceof Error ? err.message : '操作失败', 'error')
    } finally {
      setActingId('')
    }
  }

  const handleSignSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (!contractTarget) return
    await mutateDealer(contractTarget.userId, {
      action: 'sign_enterprise_contract',
      companyName: contractCompany,
      contractNo,
      level: contractLevel,
    })
  }

  const handleRiskDecision = async (eventId: string, decision: 'approve' | 'reject' | 'dismiss') => {
    setActingId(eventId)
    try {
      const reviewNote = riskNotes[eventId]?.trim()
      const res = await apiFetch(`/api/admin/distribution/risk-events/${encodeURIComponent(eventId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          decision,
          ...(reviewNote ? { reviewNote } : {}),
        }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '风控审核失败'))
      notify('风控事件已处置完成', 'success')
      await loadAll()
    } catch (err) {
      notify(err instanceof Error ? err.message : '处置失败', 'error')
    } finally {
      setActingId('')
    }
  }

  const summary = overview?.summary

  return (
    <PlatformAdminShell
      active="accounts"
      eyebrow="商业化与增长"
      title="分销与合伙人管理"
      description="严守法定二级分销上限（MAX_COMMISSION_DEPTH = 2）：管理全平台推广官等级、签约企业/MCN 认证、6 维风控挂起放行与违规封禁作废。"
      actions={
        <button type="button" onClick={() => void loadAll()} className="fos-btn fos-btn-ghost fos-btn-sm">
          <AppIcon name="refresh" className="mr-1.5 h-3.5 w-3.5" />
          刷新数据
        </button>
      }
    >
      {error ? <AdminAlert tone="error" onDismiss={() => setError('')}>{error}</AdminAlert> : null}

      <div className="nori-admin-metrics">
        <AdminMetric label="活跃推广官 / 签约机构" value={`${summary?.activeDealers ?? 0} / ${summary?.enterpriseDealers ?? 0}`} icon="badgeCheck" />
        <AdminMetric label="归因锁定 GMV" value={`¥${((summary?.totalAttributedGmvFen ?? 0) / 100).toFixed(2)}`} icon="coins" />
        <AdminMetric label="在途冻结 + 可用佣金" value={`¥${((summary?.totalFrozenCny ?? 0) + (summary?.totalAvailableCny ?? 0)).toFixed(2)}`} icon="chart" />
        <AdminMetric label="待审风控告警" value={`${summary?.openRiskCount ?? 0} (P0: ${summary?.openP0RiskCount ?? 0})`} icon="alert" />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setTab('dealers')}
            className={`fos-btn fos-btn-sm ${tab === 'dealers' ? 'fos-btn-primary' : 'fos-btn-ghost'}`}
          >
            推广官与签约机构 ({dealerTotal})
          </button>
          <button
            type="button"
            onClick={() => setTab('risk')}
            className={`fos-btn fos-btn-sm ${tab === 'risk' ? 'fos-btn-primary' : 'fos-btn-ghost'}`}
          >
            风控审核队列 ({summary?.openRiskCount ?? 0})
          </button>
          <button
            type="button"
            onClick={() => setTab('payouts')}
            className={`fos-btn fos-btn-sm ${tab === 'payouts' ? 'fos-btn-primary' : 'fos-btn-ghost'}`}
          >
            提现打款与红冲 ({payouts.filter((p) => p.status === 'pending' || p.status === 'approved').length})
          </button>
        </div>

        {tab === 'dealers' ? (
          <div className="flex flex-wrap items-center gap-2">
            <AdminSearch value={search} onChange={setSearch} placeholder="搜用户名 / 公司名 / 合同号" />
            <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="fos-input py-1.5 text-[12px]">
              <option value="all">全部状态</option>
              <option value="active">正常活跃</option>
              <option value="frozen">已冻结</option>
              <option value="banned">已封禁作废</option>
            </select>
            <select value={entityFilter} onChange={(e) => setEntityFilter(e.target.value)} className="fos-input py-1.5 text-[12px]">
              <option value="all">全部主体</option>
              <option value="individual">个人推广官</option>
              <option value="enterprise">签约机构/企业</option>
            </select>
          </div>
        ) : null}
      </div>

      {loading && !overview ? (
        <AdminLoading />
      ) : tab === 'dealers' ? (
        <section className="nori-admin-panel overflow-x-auto">
          <table className="w-full text-left text-[12px]">
            <thead className="border-b border-white/10 text-white/60">
              <tr>
                <th className="px-4 py-3">推广官 / 主体资质</th>
                <th className="px-4 py-3">等级 / 状态</th>
                <th className="px-4 py-3">直推锁粉 / GMV</th>
                <th className="px-4 py-3">在途冻结 / 可用</th>
                <th className="px-4 py-3 text-right">合规治理操作</th>
              </tr>
            </thead>
            <tbody>
              {dealers.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center text-white/50">暂无推广官数据</td>
                </tr>
              ) : (
                dealers.map((d) => (
                  <tr key={d.userId} className="border-b border-white/5">
                    <td className="px-4 py-3">
                      <div className="font-semibold text-white">{d.userName}</div>
                      <div className="text-[11px] text-white/55">
                        {d.entityType === 'enterprise' && d.contractSignedAt
                          ? `签约机构：${d.companyName || '-'} · 合同 ${d.contractNo}`
                          : d.companyName
                            ? `待签约机构申请：${d.companyName}`
                            : '个人直推主体'}
                        {d.parentDealerUserId ? ' · 已归属上级机构(一级分销)' : ''}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <select
                          aria-label={`调整 ${d.userName} 等级`}
                          value={levelDrafts[d.userId] ?? (d.level as 'L1' | 'L2' | 'L3')}
                          disabled={actingId === d.userId || d.status === 'banned'}
                          onChange={(e) =>
                            setLevelDrafts((prev) => ({
                              ...prev,
                              [d.userId]: e.target.value as 'L1' | 'L2' | 'L3',
                            }))
                          }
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
                            onClick={() =>
                              void mutateDealer(d.userId, {
                                action: 'set_level',
                                level: levelDrafts[d.userId] ?? d.level,
                              })
                            }
                            className="fos-btn fos-btn-soft fos-btn-sm"
                          >
                            改档
                          </button>
                        ) : null}
                        <span className={d.status === 'active' ? 'text-emerald-300' : d.status === 'frozen' ? 'text-amber-300' : 'text-red-300'}>
                          {d.status === 'active' ? '正常' : d.status === 'frozen' ? '已冻结' : '已封禁'}
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-3 tabular-nums">
                      {d.directLockedCustomers} 客 · ¥{(d.directGmvFen / 100).toFixed(2)}
                    </td>
                    <td className="px-4 py-3 tabular-nums">
                      <span className="text-amber-300">¥{d.wallet.frozenCny.toFixed(2)}</span>
                      {' / '}
                      <span className="text-emerald-300">¥{d.wallet.availableCny.toFixed(2)}</span>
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
                            签约机构认证
                          </button>
                        ) : null}
                        {d.status === 'active' ? (
                          <button
                            type="button"
                            disabled={actingId === d.userId}
                            onClick={() => {
                              setFreezeReason('后台人工巡检冻结')
                              setFreezeTarget(d)
                            }}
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
                            onClick={() => {
                              setBanReason('严重违规刷单/劫持，永久封禁并作废待结算佣金')
                              setBanTarget(d)
                            }}
                            className="fos-btn fos-btn-ghost fos-btn-sm text-red-300"
                          >
                            封禁作废
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </section>
      ) : tab === 'risk' ? (
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <select value={riskStatusFilter} onChange={(e) => setRiskStatusFilter(e.target.value)} className="fos-input py-1.5 text-[12px]">
              <option value="open">待人工审理</option>
              <option value="approved">已审核放行</option>
              <option value="rejected">已驳回作废</option>
              <option value="all">全部风控记录</option>
            </select>
          </div>

          <div className="nori-admin-panel overflow-x-auto">
            <table className="w-full text-left text-[12px]">
              <thead className="border-b border-white/10 text-white/60">
                <tr>
                  <th className="px-4 py-3">风险级别 / 规则</th>
                  <th className="px-4 py-3">关联推广官</th>
                  <th className="px-4 py-3">风险研判说明</th>
                  <th className="px-4 py-3">时间 / 状态</th>
                  <th className="px-4 py-3 text-right">审核处置</th>
                </tr>
              </thead>
              <tbody>
                {riskEvents.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-10 text-center text-white/50">当前筛选下暂无风控事件</td>
                  </tr>
                ) : (
                  riskEvents.map((ev) => (
                    <tr key={ev.id} className="border-b border-white/5">
                      <td className="px-4 py-3">
                        <span className={`mr-1.5 rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${ev.severity === 'P0' ? 'bg-red-500/20 text-red-300' : 'bg-amber-500/20 text-amber-300'}`}>
                          {ev.severity}
                        </span>
                        <span className="font-mono text-[11px] text-white/80">{ev.ruleCode}</span>
                      </td>
                      <td className="px-4 py-3">
                        <div>{ev.dealerName || '-'}</div>
                        <div className="text-[11px] text-white/50">{ev.dealerPhoneMasked || ''}</div>
                      </td>
                      <td className="px-4 py-3 max-w-[360px] text-white/80">{ev.summary}</td>
                      <td className="px-4 py-3 text-[11px] text-white/55">
                        <div>{new Date(ev.createdAt).toLocaleString('zh-CN')}</div>
                        <div className={RISK_STATUS_LABELS[ev.status]?.cls || 'text-white/60'}>
                          {RISK_STATUS_LABELS[ev.status]?.text || ev.status}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        {ev.status === 'open' ? (
                          <div className="flex flex-wrap items-center justify-end gap-1.5">
                            <input
                              type="text"
                              value={riskNotes[ev.id] || ''}
                              onChange={(e) => setRiskNotes((prev) => ({ ...prev, [ev.id]: e.target.value }))}
                              placeholder="审核备注（可选）"
                              maxLength={120}
                              className="fos-input w-[140px] py-1 text-[11px]"
                            />
                            <button
                              type="button"
                              disabled={actingId === ev.id}
                              onClick={() => void handleRiskDecision(ev.id, 'approve')}
                              className="fos-btn fos-btn-ghost fos-btn-sm text-emerald-300"
                            >
                              放行入账
                            </button>
                            <button
                              type="button"
                              disabled={actingId === ev.id}
                              onClick={() => void handleRiskDecision(ev.id, 'reject')}
                              className="fos-btn fos-btn-ghost fos-btn-sm text-red-300"
                            >
                              驳回作废
                            </button>
                          </div>
                        ) : ev.reviewNote ? (
                          <div className="text-right text-[11px] text-white/55">{ev.reviewNote}</div>
                        ) : null}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      ) : (
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <select value={payoutStatusFilter} onChange={(e) => setPayoutStatusFilter(e.target.value)} className="fos-input py-1.5 text-[12px]">
              <option value="all">全部提现单</option>
              <option value="pending">待审核</option>
              <option value="approved">已批准待打款</option>
              <option value="paid">已打款</option>
              <option value="rejected">已驳回</option>
            </select>
          </div>

          <div className="nori-admin-panel overflow-x-auto">
            <table className="w-full text-left text-[12px]">
              <thead className="border-b border-white/10 text-white/60">
                <tr>
                  <th className="px-4 py-3">提现单号 / 主体</th>
                  <th className="px-4 py-3">申报月份</th>
                  <th className="px-4 py-3">税前 / 代扣 / 实发</th>
                  <th className="px-4 py-3">发票 / 状态</th>
                  <th className="px-4 py-3 text-right">打款与红冲操作</th>
                </tr>
              </thead>
              <tbody>
                {payouts.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-10 text-center text-white/50">暂无提现申请记录</td>
                  </tr>
                ) : (
                  payouts.map((p) => (
                    <tr key={p.id} className="border-b border-white/5">
                      <td className="px-4 py-3">
                        <div className="font-mono text-white">{p.payoutNo}</div>
                        <div className="text-[11px] text-white/55">
                          {p.dealerName}{p.companyName ? ` · ${p.companyName}` : p.realNameMasked ? ` · ${p.realNameMasked}` : ''}
                        </div>
                      </td>
                      <td className="px-4 py-3">{p.shanghaiTaxMonth} · {ENTITY_TYPE_LABELS[p.entityType] || p.entityType}</td>
                      <td className="px-4 py-3 tabular-nums">
                        ¥{p.grossCny.toFixed(2)} / <span className="text-amber-300">-¥{p.taxCny.toFixed(2)}</span> / <strong className="text-emerald-300">¥{p.netCny.toFixed(2)}</strong>
                      </td>
                      <td className="px-4 py-3 text-[11px]">
                        <div>
                          状态：<span className={PAYOUT_STATUS_LABELS[p.status]?.cls || ''}>{PAYOUT_STATUS_LABELS[p.status]?.text || p.status}</span>
                        </div>
                        {p.entityType === 'enterprise' ? (
                          <div className={p.invoiceStatus === 'voided_red_letter' ? 'text-red-300' : 'text-white/60'}>
                            专票：{p.invoiceNo || '-'}（{INVOICE_STATUS_LABELS[p.invoiceStatus] || p.invoiceStatus}）
                          </div>
                        ) : null}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap justify-end gap-1.5">
                          {p.status === 'pending' ? (
                            <button type="button" disabled={actingId === p.id} onClick={() => void mutatePayout(p.id, 'approve')} className="fos-btn fos-btn-ghost fos-btn-sm">
                              批准
                            </button>
                          ) : null}
                          {p.status === 'pending' || p.status === 'approved' ? (
                            <>
                              <button type="button" disabled={actingId === p.id} onClick={() => void mutatePayout(p.id, 'mark_paid')} className="fos-btn fos-btn-ghost fos-btn-sm text-emerald-300">
                                标记已打款
                              </button>
                              <button type="button" disabled={actingId === p.id} onClick={() => void mutatePayout(p.id, 'reject', { rejectReason: '财务复核驳回' })} className="fos-btn fos-btn-ghost fos-btn-sm text-red-300">
                                驳回退回
                              </button>
                            </>
                          ) : null}
                          {p.entityType === 'enterprise' && p.invoiceStatus === 'pending' ? (
                            <button type="button" disabled={actingId === p.id} onClick={() => void mutatePayout(p.id, 'verify_invoice')} className="fos-btn fos-btn-ghost fos-btn-sm text-sky-300">
                              核验专票
                            </button>
                          ) : null}
                          {p.entityType === 'enterprise' && p.invoiceStatus !== 'voided_red_letter' ? (
                            <button
                              type="button"
                              disabled={actingId === p.id}
                              onClick={() => {
                                setRedLetterNotice('')
                                setRedLetterTarget(p)
                              }}
                              className="fos-btn fos-btn-ghost fos-btn-sm text-red-300"
                            >
                              发票红冲挂账
                            </button>
                          ) : null}
                          {p.invoiceStatus === 'voided_red_letter' ? (
                            <button type="button" disabled={actingId === p.id} onClick={() => void mutatePayout(p.id, 'resolve_invoice_hold')} className="fos-btn fos-btn-ghost fos-btn-sm text-emerald-300">
                              重开专票解除挂账
                            </button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {contractTarget ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/65 p-4"
          role="dialog"
          aria-modal="true"
          onClick={(event) => {
            if (event.target === event.currentTarget && !actingId) setContractTarget(null)
          }}
        >
          <form
            onSubmit={(e) => void handleSignSubmit(e)}
            className="my-auto max-h-[90vh] w-full max-w-[460px] overflow-y-auto rounded-[16px] border border-white/15 bg-[#121622] p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-[16px] font-bold text-white">签约合作机构 / MCN 认证</h3>
              <button type="button" onClick={() => setContractTarget(null)} className="text-white/60 hover:text-white">
                <AppIcon name="close" className="h-4 w-4" />
              </button>
            </div>
            <p className="text-[12px] text-white/65">
              认证后账号 <strong>{contractTarget.userName}</strong> 将获得 S 开头一级分销商招募码权限与二级培训服务津贴（严守 MAX_COMMISSION_DEPTH = 2）。
            </p>
            <div className="space-y-3 text-[12px]">
              <label className="block space-y-1">
                <span className="text-white/70">企业/机构工商全称</span>
                <input
                  type="text"
                  required
                  value={contractCompany}
                  onChange={(e) => setContractCompany(e.target.value)}
                  className="fos-input w-full"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-white/70">签约合作协议编号</span>
                <input
                  type="text"
                  required
                  value={contractNo}
                  onChange={(e) => setContractNo(e.target.value)}
                  placeholder="LM-ENT-2026-001"
                  className="fos-input w-full font-mono"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-white/70">机构起始授信等级</span>
                <select value={contractLevel} onChange={(e) => setContractLevel(e.target.value as 'L2' | 'L3')} className="fos-input w-full">
                  <option value="L2">L2 认证合伙人（2 枚招募码 · 2.5% 培训津贴）</option>
                  <option value="L3">L3 战略渠道机构（5 枚招募码 · 3.0% 培训津贴）</option>
                </select>
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setContractTarget(null)} className="fos-btn fos-btn-ghost fos-btn-sm">
                取消
              </button>
              <button type="submit" disabled={Boolean(actingId)} className="fos-btn fos-btn-primary fos-btn-sm">
                确认签署生效
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {freezeTarget ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/65 p-4"
          role="dialog"
          aria-modal="true"
          onClick={(event) => {
            if (event.target === event.currentTarget && !actingId) setFreezeTarget(null)
          }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void mutateDealer(freezeTarget.userId, {
                action: 'freeze',
                freezeReason: freezeReason.trim() || '后台人工巡检冻结',
              })
            }}
            className="my-auto max-h-[90vh] w-full max-w-[460px] overflow-y-auto rounded-[16px] border border-amber-400/25 bg-[#121622] p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-[16px] font-bold text-amber-300">确认冻结推广官账号</h3>
              <button type="button" onClick={() => setFreezeTarget(null)} className="text-white/60 hover:text-white">
                <AppIcon name="close" className="h-4 w-4" />
              </button>
            </div>
            <p className="text-[12px] leading-relaxed text-white/75">
              冻结 <strong>{freezeTarget.userName}</strong> 后，将暂停其新发码、提现与改绑权限，但仍保留其完整历史流水与存量归因客户只读对账权限，可随时解冻恢复。
            </p>
            <label className="block space-y-1 text-[12px]">
              <span className="text-white/70">冻结原因（推广官端可见，写入风控日志）</span>
              <input
                type="text"
                required
                value={freezeReason}
                onChange={(e) => setFreezeReason(e.target.value)}
                className="fos-input w-full"
              />
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" disabled={Boolean(actingId)} onClick={() => setFreezeTarget(null)} className="fos-btn fos-btn-ghost fos-btn-sm">
                取消
              </button>
              <button type="submit" disabled={Boolean(actingId)} className="fos-btn fos-btn-sm border border-amber-400/40 bg-amber-500/20 text-amber-200 hover:bg-amber-500/30">
                {actingId === freezeTarget.userId ? '处理中...' : '确认冻结'}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {banTarget ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/65 p-4"
          role="dialog"
          aria-modal="true"
          onClick={(event) => {
            if (event.target === event.currentTarget && !actingId) setBanTarget(null)
          }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void mutateDealer(banTarget.userId, {
                action: 'ban',
                freezeReason: banReason.trim() || '严重违规封禁并作废待结算佣金',
              })
            }}
            className="my-auto max-h-[90vh] w-full max-w-[460px] overflow-y-auto rounded-[16px] border border-red-400/25 bg-[#121622] p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-[16px] font-bold text-red-300">确认永久封禁推广官并作废佣金</h3>
              <button type="button" onClick={() => setBanTarget(null)} className="text-white/60 hover:text-white">
                <AppIcon name="close" className="h-4 w-4" />
              </button>
            </div>
            <p className="text-[12px] leading-relaxed text-white/75">
              即将永久封禁 <strong>{banTarget.userName}</strong>：将立即作废全部待解冻与风控挂起佣金，并停用全部在用推广码（不可逆操作）。
            </p>
            <label className="block space-y-1 text-[12px]">
              <span className="text-white/70">封禁原因（写入风控审计日志）</span>
              <input
                type="text"
                required
                value={banReason}
                onChange={(e) => setBanReason(e.target.value)}
                className="fos-input w-full"
              />
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" disabled={Boolean(actingId)} onClick={() => setBanTarget(null)} className="fos-btn fos-btn-ghost fos-btn-sm">
                取消
              </button>
              <button type="submit" disabled={Boolean(actingId)} className="fos-btn fos-btn-sm border border-red-400/40 bg-red-500/20 text-red-200 hover:bg-red-500/30">
                {actingId === banTarget.userId ? '处理中...' : '确认永久封禁'}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {redLetterTarget ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/65 p-4"
          role="dialog"
          aria-modal="true"
          onClick={(event) => {
            if (event.target === event.currentTarget && !actingId) setRedLetterTarget(null)
          }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const notice = redLetterNotice.trim()
              if (!notice) return
              void mutatePayout(redLetterTarget.id, 'void_red_letter', { redLetterNoticeNo: notice }).then(() => {
                setRedLetterTarget(null)
              })
            }}
            className="my-auto max-h-[90vh] w-full max-w-[460px] overflow-y-auto rounded-[16px] border border-red-400/25 bg-[#121622] p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-[16px] font-bold text-red-300">企业专票红冲并冻结挂账</h3>
              <button type="button" onClick={() => setRedLetterTarget(null)} className="text-white/60 hover:text-white">
                <AppIcon name="close" className="h-4 w-4" />
              </button>
            </div>
            <p className="text-[12px] text-white/70">
              提现单 <span className="font-mono">{redLetterTarget.payoutNo}</span>（¥{redLetterTarget.grossCny.toFixed(2)}）将转入发票红冲挂账状态，扣减该推广官实际可提现额度，直至重开合规专票解除挂账。
            </p>
            <label className="block space-y-1 text-[12px]">
              <span className="text-white/70">税务红字信息表编号</span>
              <input
                type="text"
                required
                value={redLetterNotice}
                onChange={(e) => setRedLetterNotice(e.target.value)}
                placeholder="例如：HZXX-20261201-001"
                className="fos-input w-full font-mono"
              />
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" disabled={Boolean(actingId)} onClick={() => setRedLetterTarget(null)} className="fos-btn fos-btn-ghost fos-btn-sm">
                取消
              </button>
              <button type="submit" disabled={Boolean(actingId) || !redLetterNotice.trim()} className="fos-btn fos-btn-sm border border-red-400/40 bg-red-500/20 text-red-200 hover:bg-red-500/30">
                {actingId === redLetterTarget.id ? '提交中...' : '确认红冲挂账'}
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </PlatformAdminShell>
  )
}
