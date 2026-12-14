'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSession } from 'next-auth/react'
import { FosShell } from '@/components/frameos/FosShell'
import { ViewportDialogLayer } from '@/components/frameos/ViewportDialogLayer'
import { QrCodeCanvas } from '@/components/ui/QrCodeCanvas'
import { CreditRedeemCard } from '@/components/billing/CreditRedeemCard'
import { SupportGroupQrCard, type SupportGroupQrInfo } from '@/components/billing/SupportGroupQrCard'
import { AppIcon } from '@/components/ui/icons'
import { apiFetch } from '@/lib/api-fetch'
import { notifyBalanceChanged, subscribeBalanceChanges } from '@/lib/billing/client'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import { notify } from '@/lib/ui/feedback'

interface PlanItem {
  code: string
  kind: 'membership_monthly' | 'membership_yearly' | 'credit_pack' | 'seat_addon'
  tier: string
  billingCycle: 'monthly' | 'yearly' | 'once'
  name: string
  description: string
  priceFen: number
  listPriceFen: number | null
  monthlyPoints: number
  bonusPoints: number
  discountRate: number
  metadata?: Record<string, unknown>
}

interface BillingOverviewResponse {
  billingMode: string
  workspaceMode: 'personal' | 'team'
  isOwner: boolean
  canBuyCredits?: boolean
  payerUserId?: string
  payerName?: string
  balancePoints: number
  frozenPoints: number
  totalSpentPoints: number
  expiringPoints: number
  permanentPoints: number
  nextExpiringBucket: null | { id: string; points: number; expiresAt: string; sourceType: string }
  plans: PlanItem[]
  enabledProviders: Array<{ provider: 'lakala' | 'alipay' | 'wechat' | 'mock'; sandbox: boolean }>
  recentOrders: Array<{
    id: string
    orderNo: string
    planCode: string
    orderKind: string
    provider: string
    status: string
    grossFen: number
    discountFen?: number
    prorationCreditFen: number
    payableFen: number
    paidAt: string | null
    settledAt: string | null
    createdAt: string
  }>
  supportGroupQr?: SupportGroupQrInfo | null
}

interface ActiveCashierOrder {
  orderNo: string
  planCode: string
  planName: string
  orderKind?: string
  provider: 'lakala' | 'alipay' | 'wechat' | 'mock'
  status: string
  grossFen: number
  discountFen?: number
  prorationCreditFen: number
  payableFen: number
  basePoints?: number
  bonusPoints?: number
  totalPoints?: number
  checkoutUrl: string | null
  qrCodeUrl: string | null
}

interface CreditPackTierCard {
  code: 'pack_98' | 'pack_998' | 'pack_9998'
  eyebrow: string
  title: string
  subtitle: string
  badge: string | null
  priceFen: number
  basePoints: number
  bonusPoints: number
  totalPoints: number
  bonusRateLabel: string | null
  accent: 'neutral' | 'recommended' | 'studio'
  features: readonly string[]
}

const THREE_TIER_CREDIT_PACKS: readonly CreditPackTierCard[] = [
  {
    code: 'pack_98',
    eyebrow: 'STARTER · 入门体验',
    title: '98 元入门包',
    subtitle: '轻度创作与单项目验证首选，随充随用零门槛。',
    badge: null,
    priceFen: 9800,
    basePoints: 9800,
    bonusPoints: 0,
    totalPoints: 9800,
    bonusRateLabel: null,
    accent: 'neutral',
    features: [
      '到账 9,800 永久积分（基础 9,800，永不过期）',
      '全站文本、生图、视频与配音模型统一单价通用',
      '微信 / 支付宝扫码支付后秒级入账当前账号',
    ],
  },
  {
    code: 'pack_998',
    eyebrow: 'CREATOR · 创作者主力',
    title: '998 元创作者包',
    subtitle: '高频出片与批量工作流推荐档位，额外加赠 4,000 永久积分。',
    badge: '推荐 · 加赠 +4%',
    priceFen: 99800,
    basePoints: 99800,
    bonusPoints: 4000,
    totalPoints: 103800,
    bonusRateLabel: '赠 4,000 分',
    accent: 'recommended',
    features: [
      '到账 103,800 永久积分（基础 99,800 + 加赠 4,000）',
      '加赠积分同样永久有效，无使用期限与门槛限制',
      '适合连续剧集制作、批量工作流与商业交付',
    ],
  },
  {
    code: 'pack_9998',
    eyebrow: 'STUDIO · 工作室大额',
    title: '9,998 元工作室包',
    subtitle: '团队量产与机构高频消耗专属，一次性最高加赠 80,000 积分。',
    badge: '最高加赠 +8%',
    priceFen: 999800,
    basePoints: 999800,
    bonusPoints: 80000,
    totalPoints: 1079800,
    bonusRateLabel: '赠 80,000 分',
    accent: 'studio',
    features: [
      '到账 1,079,800 永久积分（基础 999,800 + 加赠 80,000）',
      '加赠 80,000 永久积分，大幅摊薄批量视频生成成本',
      '支持大额对公转账、企业开票与企微群专属响应',
    ],
  },
] as const

const PACK_BY_CODE = new Map<string, CreditPackTierCard>(
  THREE_TIER_CREDIT_PACKS.map((pack) => [pack.code, pack]),
)

const STATUS_LABELS: Record<string, { text: string; tone: string }> = {
  pending: { text: '待支付', tone: 'text-[var(--workspace-warning)] border-amber-400/30 bg-amber-500/10' },
  paid: { text: '已支付处理中', tone: 'text-sky-300 border-sky-400/30 bg-sky-500/10' },
  settled: { text: '已到账', tone: 'text-[var(--workspace-success)] border-emerald-400/30 bg-emerald-500/10' },
  refunded: { text: '已退款', tone: 'text-zinc-300 border-zinc-400/30 bg-zinc-500/10' },
  closed: { text: '已关闭', tone: 'text-zinc-400 border-zinc-500/30 bg-zinc-500/10' },
  failed: { text: '失败', tone: 'text-[var(--workspace-danger)] border-red-400/30 bg-red-500/10' },
}

const CUSTOM_PRESET_YUAN = [10, 50, 200, 500, 2000]

function formatFen(fen: number) {
  return `¥${(fen / 100).toLocaleString('zh-CN', {
    minimumFractionDigits: fen % 100 === 0 ? 0 : 2,
    maximumFractionDigits: fen % 100 === 0 ? 0 : 2,
  })}`
}

function formatPoints(points: number) {
  return Number.isInteger(points)
    ? points.toLocaleString('zh-CN')
    : points.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

function resolveScanPrompt(provider: ActiveCashierOrder['provider']): string {
  if (provider === 'wechat') return '请使用微信扫描二维码支付'
  if (provider === 'alipay') return '请使用支付宝扫描二维码支付'
  return '请使用微信或支付宝扫描二维码支付'
}

function resolveOrderDisplayName(planCode: string, payableFen: number, planNameByCode: Map<string, string>): string {
  const tierPack = PACK_BY_CODE.get(planCode)
  if (tierPack) {
    return tierPack.bonusPoints > 0
      ? `${tierPack.title}（${tierPack.totalPoints.toLocaleString('zh-CN')} 积分，含赠 ${tierPack.bonusPoints.toLocaleString('zh-CN')}）`
      : `${tierPack.title}（${tierPack.totalPoints.toLocaleString('zh-CN')} 积分）`
  }
  if (planCode === 'custom_topup') {
    return `自定义充值 ${formatFen(payableFen)}（${payableFen.toLocaleString('zh-CN')} 积分）`
  }
  if (planCode === 'pack_99' || planCode === 'pack_29' || planCode === 'pack_299' || planCode === 'pack_999') {
    return `历史算力充值 ${formatFen(payableFen)}（${payableFen.toLocaleString('zh-CN')} 积分）`
  }
  return planNameByCode.get(planCode) || `算力充值 ${formatFen(payableFen)}`
}

export function BillingCenterClient() {
  const { data: session, update: updateSession } = useSession()
  const [overview, setOverview] = useState<BillingOverviewResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [creatingPlan, setCreatingPlan] = useState('')
  const [customYuan, setCustomYuan] = useState('200')
  const [cashierOrder, setCashierOrder] = useState<ActiveCashierOrder | null>(null)
  const [simulatingAction, setSimulatingAction] = useState('')
  const [checkingCashier, setCheckingCashier] = useState(false)

  const loadOverview = useCallback(async () => {
    try {
      const response = await apiFetch('/api/billing/overview', {
        cache: 'no-store',
        headers: { 'x-silent-paywall': '1' },
      })
      if (!response.ok) {
        throw new Error(await readApiErrorMessage(response, '加载算力充值信息失败'))
      }
      const data = (await response.json()) as BillingOverviewResponse
      setOverview(data)
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载算力充值信息失败')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadOverview()
    return subscribeBalanceChanges(() => {
      void loadOverview()
    })
  }, [loadOverview])

  useEffect(() => {
    if (!cashierOrder) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !simulatingAction) {
        setCashierOrder(null)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [cashierOrder, simulatingAction])

  useEffect(() => {
    if (!cashierOrder || cashierOrder.status === 'settled' || cashierOrder.status === 'refunded' || cashierOrder.status === 'closed') {
      return
    }
    const timer = window.setInterval(() => {
      void apiFetch(`/api/payments/orders/${encodeURIComponent(cashierOrder.orderNo)}`, {
        headers: { 'x-silent-paywall': '1' },
      })
        .then(async (res) => (res.ok ? (await res.json()) as { order?: { status: string } } : null))
        .then((payload) => {
          const nextStatus = payload?.order?.status
          if (!nextStatus) return
          if (nextStatus === 'settled') {
            window.clearInterval(timer)
            setCashierOrder((cur) => (cur ? { ...cur, status: 'settled' } : null))
            notify('支付已到账！永久积分已实时充入您的账户。', 'success')
            notifyBalanceChanged()
            void updateSession()
            void loadOverview()
          } else if (nextStatus !== cashierOrder.status) {
            setCashierOrder((cur) => (cur ? { ...cur, status: nextStatus } : null))
          }
        })
        .catch(() => {})
    }, 2000)
    return () => window.clearInterval(timer)
  }, [cashierOrder, loadOverview, updateSession])

  const planNameByCode = useMemo(() => {
    const map = new Map<string, string>()
    for (const plan of overview?.plans || []) {
      map.set(plan.code, plan.name)
    }
    return map
  }, [overview])

  const activeProvider = overview?.enabledProviders[0]?.provider || null

  const startCheckout = async (planCode: string, customAmountFen?: number) => {
    if (!overview || !activeProvider) return
    setCreatingPlan(planCode)
    setError('')
    try {
      const response = await apiFetch('/api/payments/orders', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-silent-paywall': '1',
        },
        body: JSON.stringify({
          planCode,
          provider: activeProvider,
          ...(typeof customAmountFen === 'number' && customAmountFen > 0 ? { amountFen: customAmountFen } : {}),
        }),
      })
      if (!response.ok) {
        throw new Error(await readApiErrorMessage(response, '创建支付订单失败'))
      }
      const data = (await response.json()) as { order: ActiveCashierOrder }
      if (!data.order.qrCodeUrl && data.order.checkoutUrl && /^https?:\/\//.test(data.order.checkoutUrl)) {
        setCashierOrder(data.order)
        window.open(data.order.checkoutUrl, '_blank', 'noopener,noreferrer')
        return
      }
      setCashierOrder(data.order)
    } catch (err) {
      setError(err instanceof Error ? err.message : '下单失败')
    } finally {
      setCreatingPlan('')
    }
  }

  const parsedCustomYuan = Number(customYuan)
  const parsedCustomFen = Number.isFinite(parsedCustomYuan) ? Math.round(parsedCustomYuan * 100) : 0
  const isCustomAmountValid = parsedCustomFen >= 1000 && parsedCustomFen <= 5_000_000
  const customPackNudge =
    parsedCustomFen >= 80_000 && parsedCustomFen <= 120_000
      ? '提示：选择上方 ¥998 创作者包可额外获赠 +4,000 永久积分'
      : parsedCustomFen >= 800_000 && parsedCustomFen <= 1_200_000
        ? '提示：选择上方 ¥9,998 工作室包可额外获赠 +80,000 永久积分'
        : ''

  const startCustomTopup = () => {
    if (!isCustomAmountValid) {
      setError('自定义充值金额需在 ¥10 ~ ¥50,000 之间（严格按 1:100 兑换永久积分，无加赠）。')
      return
    }
    void startCheckout('custom_topup', parsedCustomFen)
  }

  const runMockAction = async (action: 'pay' | 'fail') => {
    if (!cashierOrder) return
    setSimulatingAction(action)
    try {
      const response = await apiFetch('/api/payments/mock/simulate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-silent-paywall': '1',
        },
        body: JSON.stringify({ orderNo: cashierOrder.orderNo, action }),
      })
      if (!response.ok) {
        throw new Error(await readApiErrorMessage(response, '模拟操作失败'))
      }
      const data = (await response.json()) as { order?: { status: string } }
      const nextStatus = data.order?.status || (action === 'pay' ? 'settled' : 'closed')
      setCashierOrder((cur) => (cur ? { ...cur, status: nextStatus } : null))
      if (nextStatus === 'settled') {
        notify('支付成功！永久积分已实时到账。', 'success')
        notifyBalanceChanged()
        await updateSession()
        await loadOverview()
      } else {
        notify(`订单已更新为：${STATUS_LABELS[nextStatus]?.text || nextStatus}`, 'info')
        await loadOverview()
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : '操作失败', 'error')
    } finally {
      setSimulatingAction('')
    }
  }

  const checkCashierStatusNow = async () => {
    if (!cashierOrder || checkingCashier) return
    setCheckingCashier(true)
    try {
      const res = await apiFetch(`/api/payments/orders/${encodeURIComponent(cashierOrder.orderNo)}?sync=1`, {
        cache: 'no-store',
        headers: { 'x-silent-paywall': '1' },
      })
      if (!res.ok) return
      const payload = (await res.json()) as { order?: { status: string } }
      const nextStatus = payload?.order?.status
      if (nextStatus === 'settled') {
        setCashierOrder((cur) => (cur ? { ...cur, status: 'settled' } : null))
        notify('支付已到账！永久积分已实时入账。', 'success')
        notifyBalanceChanged()
        await updateSession()
        await loadOverview()
      } else if (nextStatus) {
        setCashierOrder((cur) => (cur ? { ...cur, status: nextStatus } : null))
        notify('暂未收到支付回调，请完成支付后稍候或再次查询。', 'info')
      }
    } finally {
      setCheckingCashier(false)
    }
  }

  const canBuyCredits = overview?.canBuyCredits ?? true
  const cashierPack = cashierOrder ? PACK_BY_CODE.get(cashierOrder.planCode) : undefined
  const cashierBasePoints = cashierOrder?.basePoints ?? cashierPack?.basePoints ?? cashierOrder?.payableFen ?? 0
  const cashierBonusPoints = cashierOrder?.bonusPoints ?? cashierPack?.bonusPoints ?? 0
  const cashierTotalPoints = cashierOrder?.totalPoints ?? (cashierBasePoints + cashierBonusPoints)

  return (
    <FosShell activeKey="billing" titlebarTitle="算力充值">
      <div className="fos-scroll">
        <div className="mx-auto w-full max-w-[1120px] space-y-7 px-6 py-7 pb-14">
          {/* Hero Header */}
          <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--fos-border-soft)] pb-5">
            <div className="space-y-1.5">
              <div className="inline-flex items-center gap-2 rounded-full border border-[var(--fos-primary-border)] bg-[var(--fos-primary-soft)] px-2.5 py-0.5 text-[11px] font-semibold tracking-wide text-[var(--fos-primary-text)]">
                <AppIcon name="diamond" className="h-3 w-3" />
                <span>全站统一单价 · ¥1 = 100 永久积分</span>
              </div>
              <h1 className="text-[26px] font-bold tracking-tight text-[var(--fos-text-1)]">
                算力充值
              </h1>
              <p className="text-[13px] text-[var(--fos-text-3)]">
                全站所有用户模型消耗单价完全一致，不设等级门槛。充值积分永久有效，选择高档算力包可享一次性加赠积分。
              </p>
            </div>
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadOverview()}
              className="fos-btn fos-btn-ghost fos-btn-sm"
            >
              <AppIcon name="refresh" className={`mr-1 h-3.5 w-3.5${loading ? ' animate-spin' : ''}`} />
              刷新账户
            </button>
          </div>

          {overview && overview.enabledProviders.length === 0 ? (
            <div className="flex items-start gap-2.5 rounded-[12px] border border-amber-400/30 bg-amber-500/10 px-4 py-3 text-[12px] text-[var(--workspace-warning)]">
              <AppIcon name="infoCircle" className="mt-0.5 h-4 w-4 shrink-0" />
              <span>当前暂未开启线上收款，充值按钮已暂灰保护。如需充值可扫描下方企业微信服务群二维码联系客服处理。</span>
            </div>
          ) : null}

          {error ? (
            <div className="rounded-[12px] border border-red-400/30 bg-red-500/10 px-4 py-3 text-[13px] text-[var(--workspace-danger)]">
              {error}
            </div>
          ) : null}

          {loading || !overview ? (
            <div className="rounded-[10px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)] p-10 text-center text-[13px] text-[var(--fos-text-3)]">
              正在加载账户与算力积分信息...
            </div>
          ) : (
            <>
              {/* Wallet Overview Strip (3 Clean Cards — Zero Membership/Discount Noise) */}
              <section className="grid gap-4 md:grid-cols-3" aria-label="积分钱包概览">
                <div className="rounded-[10px] border border-[var(--fos-primary-border)] bg-[var(--fos-bg-2)] p-5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12px] font-medium text-[var(--fos-text-3)]">当前可用总积分</span>
                    {overview.payerName ? (
                      <span className="max-w-[150px] truncate rounded-full border border-[var(--fos-border-soft)] bg-[var(--fos-bg-1)] px-2.5 py-0.5 text-[11px] text-[var(--fos-text-3)]">
                        直充：{overview.payerName}
                      </span>
                    ) : null}
                  </div>
                  <div className="mt-2.5 flex items-baseline gap-2">
                    <span className="font-mono text-[28px] font-bold tracking-tight tabular-nums text-[var(--fos-text-1)]">
                      {formatPoints(overview.balancePoints)}
                    </span>
                    <span className="text-[12px] text-[var(--fos-text-3)]">积分</span>
                  </div>
                  <p className="mt-2 text-[11px] text-[var(--fos-text-4)]">
                    ¥1 = 100 积分 · 全站统一透明计价，无会员差价
                  </p>
                </div>

                <div className="rounded-[10px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)] p-5">
                  <div className="text-[12px] font-medium text-[var(--fos-text-3)]">积分余额构成</div>
                  <div className="mt-3 space-y-2">
                    <div className="flex items-baseline justify-between text-[13px]">
                      <span className="text-[var(--fos-text-3)]">永久积分（含加赠）</span>
                      <span className="font-mono font-bold tabular-nums text-[var(--workspace-success)]">
                        {formatPoints(overview.permanentPoints)}
                      </span>
                    </div>
                    <div className="flex items-baseline justify-between text-[13px]">
                      <span className="text-[var(--fos-text-3)]">活动 / 体验分</span>
                      <span className="font-mono font-bold tabular-nums text-[var(--workspace-warning)]">
                        {formatPoints(overview.expiringPoints)}
                      </span>
                    </div>
                  </div>
                  <div className="mt-2.5 text-[11px] text-[var(--fos-text-4)]">
                    {overview.nextExpiringBucket
                      ? `体验分到期：${new Date(overview.nextExpiringBucket.expiresAt).toLocaleDateString('zh-CN')}（${formatPoints(overview.nextExpiringBucket.points)} 分）`
                      : '充值与加赠积分均为永久积分，永不过期'}
                  </div>
                </div>

                <div className="rounded-[10px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)] p-5">
                  <div className="text-[12px] font-medium text-[var(--fos-text-3)]">使用与在途概况</div>
                  <div className="mt-3 space-y-2">
                    <div className="flex items-baseline justify-between text-[13px]">
                      <span className="text-[var(--fos-text-3)]">任务冻结在途</span>
                      <span className="font-mono font-semibold tabular-nums text-[var(--fos-text-1)]">
                        {formatPoints(overview.frozenPoints)}
                      </span>
                    </div>
                    <div className="flex items-baseline justify-between text-[13px]">
                      <span className="text-[var(--fos-text-3)]">累计已消耗</span>
                      <span className="font-mono font-semibold tabular-nums text-[var(--fos-text-2)]">
                        {formatPoints(overview.totalSpentPoints)}
                      </span>
                    </div>
                  </div>
                  <div className="mt-2.5 text-[11px] text-[var(--fos-text-4)]">
                    任务失败自动解冻退回，仅按实际成功产出扣分
                  </div>
                </div>
              </section>

              {overview.billingMode !== 'ENFORCE' ? (
                <div className="rounded-[12px] border border-amber-400/30 bg-amber-500/10 px-4 py-2.5 text-[12px] text-[var(--workspace-warning)]">
                  提示：当前环境 `BILLING_MODE={overview.billingMode}`，下单前需开启 `BILLING_MODE=ENFORCE`。
                </div>
              ) : null}

              {/* Section 1: Three-Tier Credit Packs (Hero Focus) */}
              <section className="space-y-4" aria-label="三档永久算力包">
                <div className="flex flex-wrap items-end justify-between gap-2">
                  <div>
                    <h2 className="text-[18px] font-bold tracking-tight text-[var(--fos-text-1)]">
                      精选算力包
                    </h2>
                    <p className="mt-0.5 text-[12px] text-[var(--fos-text-3)]">
                      永久有效，高档位享一次性额外加赠积分，微信 / 支付宝扫码即刻到账
                    </p>
                  </div>
                  <span className="rounded-full border border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)] px-3 py-1 text-[11px] text-[var(--fos-text-3)]">
                    基准兑换：¥1 = 100 永久积分
                  </span>
                </div>

                <div className="grid gap-5 lg:grid-cols-3">
                  {THREE_TIER_CREDIT_PACKS.map((pack) => {
                    const isRecommended = pack.accent === 'recommended'
                    const isStudio = pack.accent === 'studio'
                    const isBusy = creatingPlan === pack.code

                    return (
                      <div
                        key={pack.code}
                        data-testid={`credit-pack-card-${pack.code}`}
                        className={`relative flex flex-col overflow-hidden rounded-[10px] border p-6 transition-all ${
                          isRecommended
                            ? 'border-[var(--fos-primary-border)] bg-[var(--fos-bg-3)] shadow-xl ring-1 ring-[var(--fos-primary-border)]'
                            : isStudio
                              ? 'border-[#e6c687]/35 bg-[var(--fos-bg-2)] shadow-md'
                              : 'border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)]'
                        }`}
                      >
                        {/* Top Accent Hairline */}
                        <div
                          className={`absolute inset-x-0 top-0 h-[3px] ${
                            isRecommended
                              ? 'bg-[var(--fos-primary-text)]'
                              : isStudio
                                ? 'bg-[#e6c687]'
                                : 'bg-white/10'
                          }`}
                        />

                        {/* Eyebrow + Badge */}
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={`text-[10px] font-semibold uppercase tracking-[0.12em] ${
                              isRecommended
                                ? 'text-[var(--fos-primary-text)]'
                                : isStudio
                                  ? 'text-[#f3d99f]'
                                  : 'text-[var(--fos-text-4)]'
                            }`}
                          >
                            {pack.eyebrow}
                          </span>
                          {pack.badge ? (
                            <span
                              className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                                isRecommended
                                  ? 'border border-[var(--fos-primary-border)] bg-[var(--fos-primary-soft)] text-[var(--fos-primary-text)]'
                                  : 'border border-[#e6c687]/40 bg-[#e6c687]/12 text-[#f3d99f]'
                              }`}
                            >
                              {pack.badge}
                            </span>
                          ) : null}
                        </div>

                        {/* Title & Subtitle */}
                        <div className="mt-3">
                          <h3 className="text-[18px] font-bold text-[var(--fos-text-1)]">{pack.title}</h3>
                          <p className="mt-1 min-h-[36px] text-[12px] leading-relaxed text-[var(--fos-text-3)]">
                            {pack.subtitle}
                          </p>
                        </div>

                        {/* Price Display */}
                        <div className="mt-4 flex items-baseline gap-2">
                          <span className="font-mono text-[34px] font-bold leading-none tracking-tight tabular-nums text-[var(--fos-text-1)]">
                            {formatFen(pack.priceFen)}
                          </span>
                          <span className="text-[12px] text-[var(--fos-text-4)]">/ 一次性购买</span>
                        </div>

                        {/* Total Points Breakdown Box */}
                        <div
                          className={`mt-4 rounded-[12px] border p-3.5 ${
                            isRecommended
                              ? 'border-[var(--fos-primary-border)] bg-[var(--fos-bg-1)]'
                              : isStudio
                                ? 'border-[#e6c687]/25 bg-[var(--fos-bg-1)]'
                                : 'border-[var(--fos-border-soft)] bg-[var(--fos-bg-1)]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] text-[var(--fos-text-3)]">实际到账</span>
                            {pack.bonusRateLabel ? (
                              <span className="rounded-md bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-[var(--workspace-success)]">
                                +{pack.bonusPoints.toLocaleString('zh-CN')} 赠分
                              </span>
                            ) : (
                              <span className="text-[11px] text-[var(--fos-text-4)]">标准 1:100</span>
                            )}
                          </div>
                          <div className="mt-1.5 flex items-baseline gap-1.5">
                            <span className="font-mono text-[22px] font-bold tabular-nums text-[var(--fos-text-1)]">
                              {pack.totalPoints.toLocaleString('zh-CN')}
                            </span>
                            <span className="text-[12px] font-medium text-[var(--fos-text-3)]">永久积分</span>
                          </div>
                          <div className="mt-1 text-[11px] text-[var(--fos-text-4)]">
                            {pack.bonusPoints > 0
                              ? `基础 ${pack.basePoints.toLocaleString('zh-CN')} + 一次性加赠 ${pack.bonusPoints.toLocaleString('zh-CN')}`
                              : `基础 ${pack.basePoints.toLocaleString('zh-CN')} · 无加赠`}
                          </div>
                        </div>

                        {/* Features */}
                        <ul className="mt-4 flex-1 space-y-2.5 text-[12px] text-[var(--fos-text-2)]">
                          {pack.features.map((feat) => (
                            <li key={feat} className="flex items-start gap-2">
                              <AppIcon
                                name="check"
                                className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                                  isRecommended
                                    ? 'text-[var(--fos-primary-text)]'
                                    : isStudio
                                      ? 'text-[#f3d99f]'
                                      : 'text-[var(--workspace-success)]'
                                }`}
                              />
                              <span className="leading-snug">{feat}</span>
                            </li>
                          ))}
                        </ul>

                        {/* CTA */}
                        <button
                          type="button"
                          disabled={!canBuyCredits || !activeProvider || Boolean(creatingPlan)}
                          onClick={() => void startCheckout(pack.code)}
                          className={`fos-btn mt-6 w-full justify-center ${
                            isRecommended ? 'fos-btn-primary' : 'fos-btn-soft'
                          }`}
                        >
                          {isBusy
                            ? '正在生成收款码...'
                            : `立即充值 ${formatFen(pack.priceFen)}`}
                        </button>
                      </div>
                    )
                  })}
                </div>
              </section>

              {/* Section 2: Custom Amount Top-up (¥10 ~ ¥50,000, Strict 1:100, Zero Bonus) */}
              <section className="space-y-3" aria-label="自定义金额充值">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-[17px] font-bold text-[var(--fos-text-1)]">自定义金额充值</h2>
                  <span className="text-[12px] text-[var(--fos-text-3)]">
                    支持 ¥10 ~ ¥50,000 任意整数金额 · 严格按 1:100 兑换永久积分（无加赠）
                  </span>
                </div>

                <div className="rounded-[10px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)] p-5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-3">
                      <div className="flex items-center gap-2 rounded-[10px] border border-[var(--fos-border-mid)] bg-[var(--fos-bg-1)] px-3.5 py-2 focus-within:border-[var(--fos-primary-border)]">
                        <span className="text-[15px] font-bold text-[var(--fos-text-2)]">¥</span>
                        <input
                          type="number"
                          min={10}
                          max={50000}
                          step={1}
                          value={customYuan}
                          onChange={(e) => setCustomYuan(e.target.value)}
                          placeholder="输入金额（元）"
                          aria-label="自定义充值金额（元）"
                          className="w-[120px] bg-transparent font-mono text-[17px] font-bold tabular-nums text-[var(--fos-text-1)] outline-none"
                        />
                        <span className="text-[12px] text-[var(--fos-text-3)]">元</span>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {CUSTOM_PRESET_YUAN.map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => setCustomYuan(String(preset))}
                            className={`rounded-[8px] border px-2.5 py-1.5 font-mono text-[12px] font-semibold transition-colors ${
                              Number(customYuan) === preset
                                ? 'border-[var(--fos-primary-border)] bg-[var(--fos-primary-soft)] text-[var(--fos-primary-text)]'
                                : 'border-[var(--fos-border-soft)] bg-[var(--fos-bg-1)] text-[var(--fos-text-2)] hover:border-[var(--fos-border-mid)]'
                            }`}
                          >
                            ¥{preset.toLocaleString('zh-CN')}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-4">
                      <div className="text-right">
                        <div className="text-[12px] text-[var(--fos-text-3)]">
                          预计到账（1:100 · 无加赠）
                        </div>
                        <div className="font-mono text-[18px] font-bold tabular-nums text-[var(--fos-text-1)]">
                          {isCustomAmountValid ? parsedCustomFen.toLocaleString('zh-CN') : '0'}{' '}
                          <span className="font-sans text-[12px] font-normal text-[var(--fos-text-3)]">永久积分</span>
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={!canBuyCredits || !isCustomAmountValid || !activeProvider || Boolean(creatingPlan)}
                        onClick={startCustomTopup}
                        className="fos-btn fos-btn-primary"
                      >
                        {creatingPlan === 'custom_topup'
                          ? '正在生成收款码...'
                          : `立即充值 ${isCustomAmountValid ? formatFen(parsedCustomFen) : ''}`}
                      </button>
                    </div>
                  </div>

                  {customPackNudge ? (
                    <div className="mt-3 flex items-center gap-2 rounded-[10px] border border-emerald-400/25 bg-emerald-500/10 px-3 py-2 text-[12px] text-[var(--workspace-success)]">
                      <AppIcon name="sparkles" className="h-3.5 w-3.5 shrink-0" />
                      <span>{customPackNudge}</span>
                    </div>
                  ) : null}
                </div>
              </section>

              {/* Section 2.5: Credit Redemption Code (Non-super-admin only) */}
              {session?.user?.role !== 'super_admin' ? (
                <CreditRedeemCard
                  onRedeemed={() => {
                    void updateSession()
                    void loadOverview()
                  }}
                />
              ) : null}

              {/* Section 3: Enterprise WeCom Support Group QR (Admin Configurable) */}
              <SupportGroupQrCard qr={overview.supportGroupQr} variant="banner" />

              {/* Section 4: Recent Orders */}
              <section className="space-y-3" aria-label="最近充值记录">
                <h2 className="text-[17px] font-bold text-[var(--fos-text-1)]">最近充值记录</h2>
                <div className="overflow-x-auto rounded-[10px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)]">
                  <table className="w-full text-left text-[12px]">
                    <thead className="border-b border-[var(--fos-border-soft)] text-[var(--fos-text-3)]">
                      <tr>
                        <th className="px-4 py-3">订单号</th>
                        <th className="px-4 py-3">充值内容</th>
                        <th className="px-4 py-3">实付金额</th>
                        <th className="px-4 py-3">状态</th>
                        <th className="px-4 py-3">创建时间</th>
                      </tr>
                    </thead>
                    <tbody>
                      {overview.recentOrders.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="px-4 py-7 text-center text-[var(--fos-text-4)]">
                            暂无充值记录
                          </td>
                        </tr>
                      ) : (
                        overview.recentOrders.map((ord) => {
                          const badge = STATUS_LABELS[ord.status] || {
                            text: ord.status,
                            tone: 'text-zinc-300 border-zinc-500/30',
                          }
                          return (
                            <tr key={ord.id} className="border-b border-[var(--fos-border-soft)]/50">
                              <td className="px-4 py-3 font-mono text-[11px] text-[var(--fos-text-2)]">{ord.orderNo}</td>
                              <td className="px-4 py-3 text-[var(--fos-text-1)]">
                                {resolveOrderDisplayName(ord.planCode, ord.payableFen, planNameByCode)}
                              </td>
                              <td className="px-4 py-3 font-mono font-semibold tabular-nums text-[var(--fos-text-1)]">
                                {formatFen(ord.payableFen)}
                              </td>
                              <td className="px-4 py-3">
                                <span className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold ${badge.tone}`}>
                                  {badge.text}
                                </span>
                              </td>
                              <td className="px-4 py-3 text-[var(--fos-text-4)]">
                                {new Date(ord.createdAt).toLocaleString('zh-CN')}
                              </td>
                            </tr>
                          )
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}
        </div>
      </div>

      {/* Direct QR Checkout Modal */}
      {cashierOrder ? (
        <ViewportDialogLayer>
          <div
            className="fixed inset-0 z-[85] flex items-center justify-center overflow-y-auto bg-black/65 p-4 backdrop-blur-sm"
            role="dialog"
            aria-modal="true"
            onClick={(event) => {
              if (event.target === event.currentTarget && !simulatingAction) setCashierOrder(null)
            }}
          >
            <div className="billing-checkout my-auto max-h-[90vh] w-full max-w-[420px] overflow-y-auto rounded-[10px] border border-[var(--workspace-border)] p-6 shadow-2xl">
              <div className="flex items-start justify-between">
                <div>
                  <h3 className="text-[17px] font-bold text-[var(--fos-text-1)]">扫码支付</h3>
                  <p className="mt-0.5 text-[12px] text-[var(--fos-text-3)]">{cashierOrder.planName}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setCashierOrder(null)}
                  aria-label="关闭支付弹窗"
                  className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--fos-text-4)] hover:bg-[var(--fos-fill-mid)]"
                >
                  <AppIcon name="close" className="h-4 w-4" />
                </button>
              </div>

              <div className="mt-4 rounded-[12px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-1)] p-4">
                <div className="flex items-baseline justify-between">
                  <span className="text-[12px] text-[var(--fos-text-3)]">应付金额</span>
                  <span className="font-mono text-[24px] font-bold tabular-nums text-[var(--fos-primary-text)]">
                    {formatFen(cashierOrder.payableFen)}
                  </span>
                </div>
                <div className="mt-1.5 flex justify-between text-[11px] text-[var(--workspace-success)]">
                  <span>
                    {cashierBonusPoints > 0
                      ? `基础 ${cashierBasePoints.toLocaleString('zh-CN')} + 加赠 ${cashierBonusPoints.toLocaleString('zh-CN')}`
                      : '直充当前账号（1:100 永久积分）'}
                  </span>
                  <span className="font-semibold">+{cashierTotalPoints.toLocaleString('zh-CN')} 永久积分</span>
                </div>
                <div className="mt-2 border-t border-[var(--fos-border-soft)] pt-2 font-mono text-[11px] text-[var(--fos-text-4)]">
                  订单号：{cashierOrder.orderNo}
                </div>
              </div>

              {cashierOrder.status === 'settled' ? (
                <div className="mt-4 rounded-[12px] border border-emerald-400/30 bg-emerald-500/10 p-4 text-center text-[13px] font-semibold text-[var(--workspace-success)]">
                  <AppIcon name="check" className="mr-1.5 inline h-4 w-4" />
                  支付已到账！永久积分已实时更新。
                </div>
              ) : cashierOrder.provider === 'mock' ? (
                <div className="mt-4 space-y-2">
                  <p className="text-[12px] text-[var(--fos-text-3)]">当前为测试沙箱环境，可点击模拟支付完成：</p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={Boolean(simulatingAction)}
                      onClick={() => void runMockAction('pay')}
                      className="fos-btn fos-btn-primary flex-1"
                    >
                      {simulatingAction === 'pay' ? '处理中...' : '模拟支付成功'}
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(simulatingAction)}
                      onClick={() => void runMockAction('fail')}
                      className="fos-btn fos-btn-ghost"
                    >
                      取消订单
                    </button>
                  </div>
                </div>
              ) : (
                <div className="mt-4 space-y-4 text-center">
                  {cashierOrder.qrCodeUrl ? (
                    <div className="flex flex-col items-center gap-3 rounded-[10px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-1)] px-4 py-5">
                      <div className="rounded-[12px] bg-white p-2.5 shadow-sm">
                        <QrCodeCanvas value={cashierOrder.qrCodeUrl} size={220} />
                      </div>
                      <div className="text-[13px] font-medium text-[var(--fos-text-2)]">
                        {resolveScanPrompt(cashierOrder.provider)}
                      </div>
                    </div>
                  ) : cashierOrder.checkoutUrl && /^https?:\/\//.test(cashierOrder.checkoutUrl) ? (
                    <a
                      href={cashierOrder.checkoutUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="fos-btn fos-btn-primary w-full justify-center"
                    >
                      打开支付页面完成付款
                    </a>
                  ) : (
                    <div className="rounded-[12px] border border-amber-400/30 bg-amber-500/10 p-4 text-[12px] text-[var(--workspace-warning)]">
                      暂未获取到有效收款码，请关闭后重新发起支付。
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-2 pt-1 text-left">
                    <span className="text-[11px] text-[var(--fos-text-4)]">支付完成后自动到账，无需手动刷新。</span>
                    <button
                      type="button"
                      disabled={checkingCashier}
                      onClick={() => void checkCashierStatusNow()}
                      className="fos-btn fos-btn-soft fos-btn-sm shrink-0"
                    >
                      {checkingCashier ? '查询中...' : '我已支付，立即查询'}
                    </button>
                  </div>
                </div>
              )}

              <div className="mt-4 flex justify-end">
                <button type="button" onClick={() => setCashierOrder(null)} className="fos-btn fos-btn-ghost fos-btn-sm">
                  {cashierOrder.status === 'settled' ? '完成' : '关闭'}
                </button>
              </div>
            </div>
          </div>
        </ViewportDialogLayer>
      ) : null}
    </FosShell>
  )
}
