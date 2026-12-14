'use client'

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { AppIcon } from '@/components/ui/icons'
import { apiFetch } from '@/lib/api-fetch'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import { notifyBalanceChanged } from '@/lib/billing/client'
import { computeConsolidatedLaborTax } from '@/lib/distribution/tax-calc'
import { notify } from '@/lib/ui/feedback'

interface PayoutRow {
  id: string
  payoutNo: string
  entityType: string
  shanghaiTaxMonth: string
  grossCny: number
  taxCny: number
  netCny: number
  status: string
  invoiceStatus: string
  invoiceNo: string | null
  redLetterNoticeNo: string | null
  rejectReason: string | null
  paidAt: string | null
  createdAt: string
}

interface ConversionRow {
  id: string
  conversionNo: string
  cashCny: number
  multiplier: number
  pointsGranted: number
  createdAt: string
}

interface ExportJobRow {
  id: string
  jobNo: string
  exportType: string
  status: string
  rowCount: number
  expiresAt: string | null
  errorMessage: string | null
  createdAt: string
}

const PAYOUT_STATUS_LABELS: Record<string, { text: string; cls: string }> = {
  pending: { text: '待财务审核', cls: 'border-amber-400/30 bg-amber-500/10 text-amber-300' },
  approved: { text: '已批准待打款', cls: 'border-sky-400/30 bg-sky-500/10 text-sky-300' },
  paid: { text: '已打款到账', cls: 'border-emerald-400/30 bg-emerald-500/10 text-emerald-300' },
  rejected: { text: '已驳回退回', cls: 'border-red-400/30 bg-red-500/10 text-red-300' },
}

const INVOICE_STATUS_LABELS: Record<string, string> = {
  none: '免专票',
  not_required: '免专票',
  pending: '待核验',
  verified: '已核验',
  voided_red_letter: '发票异常暂缓',
}

const EXPORT_TYPE_LABELS: Record<string, string> = {
  ledger: '分成明细流水',
  crm: '归因客户清单',
  payouts: '提现个税记录',
}

const EXPORT_STATUS_LABELS: Record<string, { text: string; cls: string }> = {
  queued: { text: '排队生成中', cls: 'text-amber-300' },
  processing: { text: '正在导出...', cls: 'text-sky-300' },
  ready: { text: '已就绪可下载', cls: 'text-emerald-300' },
  failed: { text: '导出失败', cls: 'text-red-300' },
  expired: { text: '已过期清理', cls: 'text-zinc-400' },
}

export function PartnerSettlementTab({
  profile,
  wallet,
  isReadOnly,
  refreshKey = 0,
  onRefreshCore,
}: {
  profile: {
    entityType: string
    contractSignedAt: string | null
    companyName: string | null
    realNameStatus: string
    realNameMasked: string | null
    payoutSummary: null | { channel: string; accountMasked: string; holderMasked: string }
  }
  wallet: {
    availableCny: number
    withdrawingCny: number
    invoiceHoldCny: number
    withdrawableCny: number
  }
  isReadOnly: boolean
  refreshKey?: number
  onRefreshCore: () => Promise<void>
}) {
  const realNameSectionRef = useRef<HTMLFormElement>(null)
  const isEnterpriseContracted = profile.entityType === 'enterprise' && profile.contractSignedAt != null
  const isRealNameReady = profile.realNameStatus === 'verified' && Boolean(profile.payoutSummary)

  // Real-name + encrypted payout account + enterprise header state
  const [realName, setRealName] = useState('')
  const [idNumber, setIdNumber] = useState('')
  const [payoutChannel, setPayoutChannel] = useState('alipay')
  const [payoutAccount, setPayoutAccount] = useState('')
  const [savingPayout, setSavingPayout] = useState(false)
  const [companyName, setCompanyName] = useState(profile.companyName || '')
  const [savingEnterprise, setSavingEnterprise] = useState(false)

  // Settlement data
  const [payouts, setPayouts] = useState<PayoutRow[]>([])
  const [conversions, setConversions] = useState<ConversionRow[]>([])
  const [exportJobs, setExportJobs] = useState<ExportJobRow[]>([])
  const [monthlyConsolidated, setMonthlyConsolidated] = useState<{
    priorMonthGrossCny: number
    priorMonthTaxCny: number
  }>({ priorMonthGrossCny: 0, priorMonthTaxCny: 0 })

  // Withdrawal & conversion & export forms
  const [withdrawAmount, setWithdrawAmount] = useState('100')
  const [showTaxDetail, setShowTaxDetail] = useState(false)
  const [invoiceNo, setInvoiceNo] = useState('')
  const [requestingPayout, setRequestingPayout] = useState(false)

  const [convertAmount, setConvertAmount] = useState('10')
  const [converting, setConverting] = useState(false)

  const [exportType, setExportType] = useState<'ledger' | 'crm' | 'payouts'>('ledger')
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [creatingExport, setCreatingExport] = useState(false)

  useEffect(() => {
    setCompanyName(profile.companyName || '')
  }, [profile.companyName])

  const loadSettlement = useCallback(async () => {
    const [payRes, expRes] = await Promise.all([
      apiFetch('/api/partner/payouts', { cache: 'no-store', headers: { 'x-silent-paywall': '1' } }),
      apiFetch('/api/partner/exports', { cache: 'no-store', headers: { 'x-silent-paywall': '1' } }),
    ])
    if (payRes.ok) {
      const json = (await payRes.json()) as {
        payouts: PayoutRow[]
        conversions: ConversionRow[]
        monthlyConsolidated?: { priorMonthGrossCny: number; priorMonthTaxCny: number }
      }
      setPayouts(json.payouts || [])
      setConversions(json.conversions || [])
      if (json.monthlyConsolidated) setMonthlyConsolidated(json.monthlyConsolidated)
    }
    if (expRes.ok) {
      const json = (await expRes.json()) as { jobs: ExportJobRow[] }
      setExportJobs(json.jobs || [])
    }
  }, [])

  useEffect(() => {
    void loadSettlement()
  }, [loadSettlement, refreshKey])

  const hasActiveExportJob = exportJobs.some((j) => j.status === 'queued' || j.status === 'processing')
  useEffect(() => {
    if (!hasActiveExportJob) return
    const timer = window.setInterval(() => {
      void loadSettlement()
    }, 3000)
    return () => window.clearInterval(timer)
  }, [hasActiveExportJob, loadSettlement])

  const taxPreview = useMemo(() => {
    const gross = Number(withdrawAmount)
    if (isEnterpriseContracted || !Number.isFinite(gross) || gross <= 0) {
      return null
    }
    return computeConsolidatedLaborTax({
      priorMonthGrossCny: monthlyConsolidated.priorMonthGrossCny,
      priorMonthTaxCny: monthlyConsolidated.priorMonthTaxCny,
      requestGrossCny: gross,
    })
  }, [
    withdrawAmount,
    isEnterpriseContracted,
    monthlyConsolidated.priorMonthGrossCny,
    monthlyConsolidated.priorMonthTaxCny,
  ])

  const handleSavePayoutConfig = async (event: FormEvent) => {
    event.preventDefault()
    setSavingPayout(true)
    try {
      const res = await apiFetch('/api/partner/profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-silent-paywall': '1' },
        body: JSON.stringify({
          action: 'update_payout',
          realName,
          idNumber,
          payoutChannel,
          payoutAccount,
        }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '保存实名与收款资料失败'))
      notify('实名认证与加密收款账户已更新。', 'success')
      setIdNumber('')
      setPayoutAccount('')
      await onRefreshCore()
      await loadSettlement()
    } catch (err) {
      notify(err instanceof Error ? err.message : '保存失败', 'error')
    } finally {
      setSavingPayout(false)
    }
  }

  const handleApplyEnterprise = async (event: FormEvent) => {
    event.preventDefault()
    if (!companyName.trim()) return
    setSavingEnterprise(true)
    try {
      const res = await apiFetch('/api/partner/profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-silent-paywall': '1' },
        body: JSON.stringify({ action: 'apply_enterprise', companyName }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '保存企业抬头失败'))
      notify('合作机构抬头已保存。', 'success')
      await onRefreshCore()
    } catch (err) {
      notify(err instanceof Error ? err.message : '保存失败', 'error')
    } finally {
      setSavingEnterprise(false)
    }
  }

  const handleRequestWithdraw = async (event: FormEvent) => {
    event.preventDefault()
    const grossCny = Number(withdrawAmount)
    if (!Number.isFinite(grossCny) || grossCny < 100) {
      notify('单笔提现最低 ¥100 起。', 'error')
      return
    }
    setRequestingPayout(true)
    try {
      const res = await apiFetch('/api/partner/payouts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-silent-paywall': '1' },
        body: JSON.stringify({
          grossCny,
          ...(isEnterpriseContracted ? { invoiceNo: invoiceNo.trim() } : {}),
        }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '提交提现申请失败'))
      notify('提现申请已提交，等待财务审核打款！', 'success')
      setInvoiceNo('')
      await onRefreshCore()
      await loadSettlement()
    } catch (err) {
      notify(err instanceof Error ? err.message : '提交提现失败', 'error')
    } finally {
      setRequestingPayout(false)
    }
  }

  const handleConvertCredits = async (event: FormEvent) => {
    event.preventDefault()
    const cashCny = Number(convertAmount)
    if (!Number.isFinite(cashCny) || cashCny < 10) {
      notify('佣金转永久积分最低 ¥10 起。', 'error')
      return
    }
    setConverting(true)
    try {
      const res = await apiFetch('/api/partner/convert-credits', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-silent-paywall': '1' },
        body: JSON.stringify({ cashCny }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '佣金兑换积分失败'))
      const data = (await res.json()) as { conversion?: { pointsGranted: number } }
      notify(`已瞬时兑换 +${data.conversion?.pointsGranted || 0} 永久算力积分！`, 'success')
      notifyBalanceChanged()
      await onRefreshCore()
      await loadSettlement()
    } catch (err) {
      notify(err instanceof Error ? err.message : '兑换失败', 'error')
    } finally {
      setConverting(false)
    }
  }

  const handleCreateExport = async (event: FormEvent) => {
    event.preventDefault()
    if (fromDate && toDate && fromDate > toDate) {
      notify('开始日期不能晚于结束日期。', 'error')
      return
    }
    setCreatingExport(true)
    try {
      const res = await apiFetch('/api/partner/exports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-silent-paywall': '1' },
        body: JSON.stringify({
          exportType,
          fromDate: fromDate || undefined,
          toDate: toDate || undefined,
        }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '创建导出任务失败'))
      notify('CSV 导出任务已生成！', 'success')
      await loadSettlement()
    } catch (err) {
      notify(err instanceof Error ? err.message : '导出失败', 'error')
    } finally {
      setCreatingExport(false)
    }
  }

  const previewPoints = Number.isFinite(Number(convertAmount)) && Number(convertAmount) >= 10
    ? Math.round(Number(convertAmount) * 110)
    : 0

  const withdrawNumber = Number(withdrawAmount)
  const withdrawExceedsBalance = Number.isFinite(withdrawNumber) && withdrawNumber > wallet.withdrawableCny + 0.0001

  return (
    <div className="space-y-6">
      {!isRealNameReady ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-amber-400/30 bg-amber-500/10 px-4 py-3 text-[12px] text-amber-200">
          <span>发起现金提现前，请先完善下方实名身份与加密收款账户（1.10x 兑换永久积分无需实名，可随时使用）。</span>
          <button
            type="button"
            onClick={() => realNameSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })}
            className="fos-btn fos-btn-ghost fos-btn-sm text-amber-200"
          >
            去完善实名资料 ↓
          </button>
        </div>
      ) : null}
      {isEnterpriseContracted && wallet.invoiceHoldCny > 0 ? (
        <div className="rounded-[12px] border border-red-400/35 bg-red-500/10 px-4 py-3 text-[13px] text-red-200">
          发票异常暂缓提现 <strong>¥{wallet.invoiceHoldCny.toFixed(2)}</strong>，请联系财务专员处理（当前可提现余额 ¥{wallet.withdrawableCny.toFixed(2)}）。
        </div>
      ) : null}

      {/* Row 1: Cash Payout & 1.10x Credit Conversion */}
      <div className="grid gap-6 md:grid-cols-2">
        <form
          onSubmit={(e) => void handleRequestWithdraw(e)}
          className="rounded-[16px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)] p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-[15px] font-bold text-[var(--fos-text-1)]">申请现金提现（≥¥100）</h3>
              <p className="text-[11px] text-[var(--fos-text-3)]">
                可提余额 <strong className="text-emerald-300">¥{wallet.withdrawableCny.toFixed(2)}</strong> · 审核中 ¥{wallet.withdrawingCny.toFixed(2)}
              </p>
            </div>
            <AppIcon name="coins" className="h-5 w-5 text-emerald-300" />
          </div>

          <div className="space-y-3 text-[12px]">
            <label className="block space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-[var(--fos-text-3)]">提现税前金额 (CNY)</span>
                <button
                  type="button"
                  disabled={isReadOnly || wallet.withdrawableCny <= 0}
                  onClick={() => setWithdrawAmount(String(Math.floor(wallet.withdrawableCny * 100) / 100))}
                  className="text-[11px] font-medium text-emerald-300 hover:underline disabled:opacity-40"
                >
                  全部可提
                </button>
              </div>
              <input
                type="number"
                step="0.01"
                min={100}
                value={withdrawAmount}
                onChange={(e) => setWithdrawAmount(e.target.value)}
                disabled={isReadOnly}
                className="fos-input w-full"
              />
            </label>
            {isEnterpriseContracted ? (
              <label className="block space-y-1">
                <span className="text-[var(--fos-text-3)]">6% 增值税专用发票号（企业专票 0% 代扣）</span>
                <input
                  type="text"
                  required
                  value={invoiceNo}
                  onChange={(e) => setInvoiceNo(e.target.value)}
                  placeholder="请输入 8~20 位专票发票号码"
                  disabled={isReadOnly}
                  className="fos-input w-full font-mono"
                />
              </label>
            ) : (
              <div className="rounded-[10px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-1)] p-3 space-y-1.5 text-[12px]">
                {taxPreview ? (
                  <>
                    <div className="flex items-center justify-between font-bold text-emerald-300">
                      <span>预计实际到账：</span>
                      <span className="text-[15px] tabular-nums">¥{taxPreview.netCny.toFixed(2)}</span>
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-[var(--fos-text-3)]">
                      <span>依法预扣劳务个税：-¥{taxPreview.taxCny.toFixed(2)}</span>
                      <button
                        type="button"
                        onClick={() => setShowTaxDetail((v) => !v)}
                        className="text-indigo-300 hover:underline"
                      >
                        {showTaxDetail ? '收起计税明细' : '查看计税明细'}
                      </button>
                    </div>
                    {showTaxDetail ? (
                      <div className="mt-1 border-t border-white/10 pt-2 text-[11px] text-white/55 space-y-0.5">
                        <div>本月累计已提：¥{monthlyConsolidated.priorMonthGrossCny.toFixed(2)}（已扣税 ¥{monthlyConsolidated.priorMonthTaxCny.toFixed(2)}）</div>
                        <div>单月 ≤ ¥800 免税，超出部分按国家劳务报酬税率累计合并代扣。</div>
                      </div>
                    ) : null}
                  </>
                ) : (
                  <div className="text-[11px] text-white/55">输入提现金额后实时试算预计到账净额</div>
                )}
              </div>
            )}
          </div>

          {withdrawExceedsBalance ? (
            <p className="text-[11px] text-amber-300">
              当前输入金额超过可提现余额（¥{wallet.withdrawableCny.toFixed(2)}），可点击「全部可提」自动填入最大额度。
            </p>
          ) : null}

          <button
            type="submit"
            disabled={isReadOnly || requestingPayout || wallet.withdrawableCny < 100 || withdrawExceedsBalance}
            className="fos-btn fos-btn-primary w-full justify-center"
          >
            {requestingPayout ? '提交中...' : '提交现金提现申请'}
          </button>
        </form>

        <form
          onSubmit={(e) => void handleConvertCredits(e)}
          className="rounded-[16px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)] p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-[15px] font-bold text-[var(--fos-text-1)]">1.10x 瞬时兑换永久积分（≥¥10）</h3>
              <p className="text-[11px] text-[var(--fos-text-3)]">
                将可提现佣金直接转为 LanmiaoTV 永久算力分（不可提现退款，立享 +10% 加赠）
              </p>
            </div>
            <AppIcon name="sparkles" className="h-5 w-5 text-sky-300" />
          </div>

          <div className="space-y-3 text-[12px]">
            <label className="block space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-[var(--fos-text-3)]">兑换金额 (CNY，可用 ¥{wallet.withdrawableCny.toFixed(2)})</span>
                <button
                  type="button"
                  disabled={isReadOnly || wallet.withdrawableCny < 10}
                  onClick={() => setConvertAmount(String(Math.floor(wallet.withdrawableCny)))}
                  className="text-[11px] font-medium text-sky-300 hover:underline disabled:opacity-40"
                >
                  全部兑换
                </button>
              </div>
              <input
                type="number"
                step="1"
                min={10}
                value={convertAmount}
                onChange={(e) => setConvertAmount(e.target.value)}
                disabled={isReadOnly}
                className="fos-input w-full"
              />
            </label>
            <div className="rounded-[10px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-1)] p-3 flex items-center justify-between text-[12px]">
              <span className="text-[var(--fos-text-3)]">预计立即到账永久积分：</span>
              <strong className="text-[16px] tabular-nums text-sky-300">+{previewPoints.toLocaleString('zh-CN')} 积分</strong>
            </div>
          </div>

          <button
            type="submit"
            disabled={isReadOnly || converting || wallet.withdrawableCny < 10}
            className="fos-btn fos-btn-ghost w-full justify-center border border-sky-400/35 text-sky-200"
          >
            {converting ? '兑换中...' : '立即按 1.10x 兑换积分'}
          </button>

          {conversions.length > 0 ? (
            <div className="border-t border-[var(--fos-border-soft)] pt-3 space-y-1 text-[11px] text-[var(--fos-text-4)]">
              <div className="font-semibold text-[var(--fos-text-3)]">最近兑换记录</div>
              {conversions.slice(0, 3).map((c) => (
                <div key={c.id} className="flex justify-between">
                  <span>{c.conversionNo} · ¥{c.cashCny.toFixed(2)}</span>
                  <span className="text-sky-300">+{c.pointsGranted} 分</span>
                </div>
              ))}
            </div>
          ) : null}
        </form>
      </div>

      {/* Row 2: Payout Requests History */}
      <div className="overflow-x-auto rounded-[16px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)]">
        <div className="border-b border-[var(--fos-border-soft)] px-4 py-3 text-[13px] font-bold text-[var(--fos-text-1)]">
          历史提现与税务 / 发票明细
        </div>
        <table className="w-full text-left text-[12px]">
          <thead className="border-b border-[var(--fos-border-soft)] text-[var(--fos-text-3)]">
            <tr>
              <th className="px-4 py-3">提现单号 / 月份</th>
              <th className="px-4 py-3">税前申请</th>
              <th className="px-4 py-3">预扣个税</th>
              <th className="px-4 py-3">实发净额</th>
              <th className="px-4 py-3">发票 / 红冲状态</th>
              <th className="px-4 py-3">审批状态</th>
            </tr>
          </thead>
          <tbody>
            {payouts.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-[var(--fos-text-4)]">暂无提现申请记录</td>
              </tr>
            ) : (
              payouts.map((p) => (
                <tr key={p.id} className="border-b border-[var(--fos-border-soft)]/50">
                  <td className="px-4 py-3">
                    <div className="font-mono text-[11px] text-[var(--fos-text-1)]">{p.payoutNo}</div>
                    <div className="text-[11px] text-[var(--fos-text-4)]">{p.shanghaiTaxMonth} · {p.entityType === 'enterprise' ? '对公专票' : '个人劳务'}</div>
                  </td>
                  <td className="px-4 py-3 tabular-nums">¥{p.grossCny.toFixed(2)}</td>
                  <td className="px-4 py-3 tabular-nums text-amber-300">-¥{p.taxCny.toFixed(2)}</td>
                  <td className="px-4 py-3 font-bold tabular-nums text-emerald-300">¥{p.netCny.toFixed(2)}</td>
                    <td className="px-4 py-3 text-[11px]">
                      {p.invoiceStatus === 'voided_red_letter' ? (
                        <span className="text-red-300">红冲挂账 ({p.redLetterNoticeNo || '-'})</span>
                      ) : p.invoiceNo ? (
                        <span>{p.invoiceNo}（{INVOICE_STATUS_LABELS[p.invoiceStatus] || p.invoiceStatus}）</span>
                      ) : (
                        <span className="text-[var(--fos-text-4)]">{INVOICE_STATUS_LABELS[p.invoiceStatus] || '-'}</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {(() => {
                        const st = PAYOUT_STATUS_LABELS[p.status] || { text: p.status, cls: 'border-[var(--fos-border-mid)] text-[var(--fos-text-2)]' }
                        return (
                          <span className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold ${st.cls}`}>
                            {st.text}
                          </span>
                        )
                      })()}
                      {p.rejectReason ? <div className="mt-1 text-[10px] text-red-300">{p.rejectReason}</div> : null}
                    </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Row 3: Async CSV Export Center */}
      <div className="rounded-[16px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-[15px] font-bold text-[var(--fos-text-1)]">导出对账单 (CSV)</h3>
            <p className="text-[11px] text-[var(--fos-text-3)]">
              支持导出学员列表、收益明细与提现记录，直接可用 Excel 打开。
            </p>
          </div>
          <form onSubmit={(e) => void handleCreateExport(e)} className="flex flex-wrap items-center gap-2">
            <select
              value={exportType}
              onChange={(e) => setExportType(e.target.value as 'ledger' | 'crm' | 'payouts')}
              className="fos-input py-1.5 text-[12px]"
            >
              <option value="ledger">分成明细流水</option>
              <option value="crm">归因客户清单</option>
              <option value="payouts">提现个税记录</option>
            </select>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="fos-input py-1 text-[12px]"
            />
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="fos-input py-1 text-[12px]"
            />
            <button type="submit" disabled={creatingExport} className="fos-btn fos-btn-primary fos-btn-sm">
              <AppIcon name="download" className="mr-1.5 h-3.5 w-3.5" />
              {creatingExport ? '导出中...' : '生成导出任务'}
            </button>
            <button
              type="button"
              onClick={() => void loadSettlement()}
              className="fos-btn fos-btn-ghost fos-btn-sm"
              title="刷新导出进度"
            >
              <AppIcon name="refresh" className={`h-3.5 w-3.5${hasActiveExportJob ? ' animate-spin' : ''}`} />
            </button>
          </form>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-[12px]">
            <thead className="border-b border-[var(--fos-border-soft)] text-[var(--fos-text-3)]">
              <tr>
                <th className="px-3 py-2">任务编号</th>
                <th className="px-3 py-2">导出数据类型</th>
                <th className="px-3 py-2">行数</th>
                <th className="px-3 py-2">状态</th>
                <th className="px-3 py-2">创建时间</th>
                <th className="px-3 py-2 text-right">下载</th>
              </tr>
            </thead>
            <tbody>
              {exportJobs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-3 py-6 text-center text-[var(--fos-text-4)]">暂无对账单导出任务</td>
                </tr>
              ) : (
                exportJobs.map((job) => {
                  const st = EXPORT_STATUS_LABELS[job.status] || { text: job.status, cls: 'text-[var(--fos-text-3)]' }
                  return (
                    <tr key={job.id} className="border-b border-[var(--fos-border-soft)]/40">
                      <td className="px-3 py-2 font-mono text-[11px]">{job.jobNo}</td>
                      <td className="px-3 py-2">{EXPORT_TYPE_LABELS[job.exportType] || job.exportType}</td>
                      <td className="px-3 py-2 tabular-nums">{job.rowCount}</td>
                      <td className={`px-3 py-2 font-medium ${st.cls}`}>{st.text}</td>
                      <td className="px-3 py-2 text-[var(--fos-text-4)]">{new Date(job.createdAt).toLocaleString('zh-CN')}</td>
                      <td className="px-3 py-2 text-right">
                        {job.status === 'ready' ? (
                          <a
                            href={`/api/partner/exports/${encodeURIComponent(job.jobNo)}/download`}
                            className="fos-btn fos-btn-ghost fos-btn-sm inline-flex items-center"
                          >
                            <AppIcon name="download" className="mr-1 h-3 w-3" />
                            下载 CSV
                          </a>
                        ) : (
                          <span className="text-[11px] text-[var(--fos-text-4)]">{job.errorMessage || (job.status === 'queued' || job.status === 'processing' ? '每 3 秒自动刷新' : '-')}</span>
                        )}
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Row 4: Real-name + Payout Config + Enterprise Header */}
      <div className="grid gap-6 md:grid-cols-2">
        <form
          id="partner-realname-form"
          ref={realNameSectionRef}
          onSubmit={(e) => void handleSavePayoutConfig(e)}
          className="rounded-[16px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)] p-5 space-y-4"
        >
          <div>
            <h3 className="text-[15px] font-bold text-[var(--fos-text-1)]">实名认证与加密收款账户</h3>
            {profile.realNameStatus === 'verified' ? (
              <div className="mt-2 rounded-[8px] border border-emerald-400/30 bg-emerald-500/10 px-3 py-2 text-[12px] text-emerald-200">
                已实名：{profile.realNameMasked} · 收款账户：{profile.payoutSummary?.channel} ({profile.payoutSummary?.accountMasked})
              </div>
            ) : null}
          </div>
          <div className="grid gap-3 sm:grid-cols-2 text-[12px]">
            <input
              type="text"
              value={realName}
              onChange={(e) => setRealName(e.target.value)}
              placeholder="真实姓名"
              disabled={isReadOnly}
              className="fos-input"
            />
            <input
              type="text"
              value={idNumber}
              onChange={(e) => setIdNumber(e.target.value.toUpperCase())}
              placeholder="18 位身份证号"
              maxLength={18}
              disabled={isReadOnly}
              className="fos-input font-mono"
            />
            <select
              value={payoutChannel}
              onChange={(e) => setPayoutChannel(e.target.value)}
              disabled={isReadOnly}
              className="fos-input"
            >
              <option value="alipay">支付宝实名账户</option>
              <option value="bank">对公 / 个人银行卡</option>
            </select>
            <input
              type="text"
              value={payoutAccount}
              onChange={(e) => setPayoutAccount(e.target.value)}
              placeholder="收款账号"
              disabled={isReadOnly}
              className="fos-input"
            />
          </div>
          <button type="submit" disabled={isReadOnly || savingPayout} className="fos-btn fos-btn-ghost fos-btn-sm">
            {savingPayout ? '保存中...' : '更新实名与收款账户'}
          </button>
        </form>

        <form
          onSubmit={(e) => void handleApplyEnterprise(e)}
          className="rounded-[16px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)] p-5 space-y-3"
        >
          <h3 className="text-[15px] font-bold text-[var(--fos-text-1)]">签约机构 / MCN 企业资质登记</h3>
          <p className="text-[12px] text-[var(--fos-text-3)]">
            登记营业执照全称并经管理员审核签约后，解锁二级招募码与对公专票 0% 代扣提现通道。
          </p>
          <div className="flex gap-2">
            <input
              type="text"
              value={companyName}
              onChange={(e) => setCompanyName(e.target.value)}
              placeholder="请输入营业执照公司全称"
              disabled={isReadOnly}
              className="fos-input flex-1"
            />
            <button type="submit" disabled={isReadOnly || savingEnterprise} className="fos-btn fos-btn-ghost fos-btn-sm">
              {savingEnterprise ? '提交中...' : '保存抬头'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
