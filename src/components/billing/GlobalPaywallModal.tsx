'use client'

import { useEffect, useRef, useState } from 'react'
import { useSession } from 'next-auth/react'
import { Link } from '@/i18n/navigation'
import { ViewportDialogLayer } from '@/components/frameos/ViewportDialogLayer'
import { QrCodeCanvas } from '@/components/ui/QrCodeCanvas'
import { CreditRedeemCard } from '@/components/billing/CreditRedeemCard'
import { SupportGroupQrCard, type SupportGroupQrInfo } from '@/components/billing/SupportGroupQrCard'
import { AppIcon } from '@/components/ui/icons'
import { OPEN_PAYWALL_EVENT, apiFetch, type OpenPaywallDetail } from '@/lib/api-fetch'
import { notifyBalanceChanged } from '@/lib/billing/client'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import { notify } from '@/lib/ui/feedback'

interface PaywallOverview {
  balancePoints: number
  payerName?: string
  enabledProviders: Array<{ provider: 'lakala' | 'alipay' | 'wechat' | 'mock'; sandbox: boolean }>
  supportGroupQr?: SupportGroupQrInfo | null
}

interface QuickOrderState {
  orderNo: string
  planCode: string
  planName: string
  provider: 'lakala' | 'alipay' | 'wechat' | 'mock'
  payableFen: number
  basePoints?: number
  bonusPoints?: number
  totalPoints?: number
  status: string
  checkoutUrl: string | null
  qrCodeUrl: string | null
}

const QUICK_PACKS = [
  {
    code: 'pack_98' as const,
    title: '98 元入门包',
    priceYuan: 98,
    basePoints: 9800,
    bonusPoints: 0,
    totalPoints: 9800,
    badge: null as string | null,
    recommended: false,
    studio: false,
  },
  {
    code: 'pack_998' as const,
    title: '998 元创作者包',
    priceYuan: 998,
    basePoints: 99800,
    bonusPoints: 4000,
    totalPoints: 103800,
    badge: '推荐 · +4%',
    recommended: true,
    studio: false,
  },
  {
    code: 'pack_9998' as const,
    title: '9,998 元工作室包',
    priceYuan: 9998,
    basePoints: 999800,
    bonusPoints: 80000,
    totalPoints: 1079800,
    badge: '加赠 +8%',
    recommended: false,
    studio: true,
  },
] as const

function resolveScanPrompt(provider: QuickOrderState['provider']): string {
  if (provider === 'wechat') return '请使用微信扫码完成支付'
  if (provider === 'alipay') return '请使用支付宝扫码完成支付'
  return '请使用微信或支付宝扫码完成支付'
}

export function GlobalPaywallModal() {
  const { data: session, update } = useSession()
  const closeTimerRef = useRef<number | null>(null)
  const [detail, setDetail] = useState<OpenPaywallDetail | null>(null)
  const [overview, setOverview] = useState<PaywallOverview | null>(null)
  const [loadingOverview, setLoadingOverview] = useState(false)
  const [creatingCode, setCreatingCode] = useState('')
  const [customYuan, setCustomYuan] = useState('200')
  const [order, setOrder] = useState<QuickOrderState | null>(null)
  const [simulating, setSimulating] = useState(false)
  const [checkingOrder, setCheckingOrder] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const onOpenPaywall = (event: Event) => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current)
        closeTimerRef.current = null
      }
      const custom = event as CustomEvent<OpenPaywallDetail>
      setDetail(custom.detail || { path: '', code: 'INSUFFICIENT_BALANCE' })
      setOrder(null)
      setError('')
    }
    window.addEventListener(OPEN_PAYWALL_EVENT, onOpenPaywall)
    return () => window.removeEventListener(OPEN_PAYWALL_EVENT, onOpenPaywall)
  }, [])

  useEffect(() => {
    if (!detail) return
    let active = true
    setLoadingOverview(true)
    void apiFetch('/api/billing/overview', {
      headers: { 'x-silent-paywall': '1' },
    })
      .then(async (res) => {
        if (!res.ok) return null
        return (await res.json()) as PaywallOverview
      })
      .then((data) => {
        if (!active || !data) return
        setOverview(data)
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoadingOverview(false)
      })
    return () => {
      active = false
    }
  }, [detail])

  useEffect(() => {
    if (!detail) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setDetail(null)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [detail])

  useEffect(() => {
    if (!order || order.status === 'settled' || order.status === 'refunded' || order.status === 'closed') {
      return
    }
    const timer = window.setInterval(() => {
      void apiFetch(`/api/payments/orders/${encodeURIComponent(order.orderNo)}`, {
        headers: { 'x-silent-paywall': '1' },
      })
        .then(async (res) => (res.ok ? (await res.json()) as { order?: { status: string } } : null))
        .then((payload) => {
          const nextStatus = payload?.order?.status
          if (!nextStatus) return
          if (nextStatus === 'settled') {
            window.clearInterval(timer)
            notify('支付成功！永久积分已立即到账，当前创作进度已保留。', 'success')
            notifyBalanceChanged()
            void update()
            setDetail(null)
            setOrder(null)
          } else if (nextStatus !== order.status) {
            setOrder((cur) => (cur ? { ...cur, status: nextStatus } : null))
          }
        })
        .catch(() => {})
    }, 2000)
    return () => window.clearInterval(timer)
  }, [order, update])

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current)
      }
    }
  }, [])

  if (!detail) return null

  const activeProvider = overview?.enabledProviders[0]?.provider || null
  const parsedCustomYuan = Number(customYuan)
  const parsedCustomFen = Number.isFinite(parsedCustomYuan) ? Math.round(parsedCustomYuan * 100) : 0
  const isCustomAmountValid = parsedCustomFen >= 1000 && parsedCustomFen <= 5_000_000

  const createQuickOrder = async (planCode: string, customAmountFen?: number) => {
    if (!activeProvider) return
    setError('')
    setCreatingCode(planCode)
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
        throw new Error(await readApiErrorMessage(response, '下单失败，请前往算力充值中心操作。'))
      }
      const data = (await response.json()) as { order: QuickOrderState }
      setOrder(data.order)
      if (!data.order.qrCodeUrl && data.order.checkoutUrl && /^https?:\/\//.test(data.order.checkoutUrl)) {
        window.open(data.order.checkoutUrl, '_blank', 'noopener,noreferrer')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建订单失败')
    } finally {
      setCreatingCode('')
    }
  }

  const simulateMockPay = async () => {
    if (!order || simulating) return
    setSimulating(true)
    setError('')
    try {
      const response = await apiFetch('/api/payments/mock/simulate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-silent-paywall': '1',
        },
        body: JSON.stringify({
          orderNo: order.orderNo,
          action: 'pay',
        }),
      })
      if (!response.ok) {
        throw new Error(await readApiErrorMessage(response, '模拟支付失败'))
      }
      notify('支付已到账，永久积分已入账！', 'success')
      notifyBalanceChanged()
      void update()
      setDetail(null)
      setOrder(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : '模拟支付失败')
    } finally {
      setSimulating(false)
    }
  }

  const checkOrderStatusNow = async () => {
    if (!order || checkingOrder) return
    setCheckingOrder(true)
    try {
      const res = await apiFetch(`/api/payments/orders/${encodeURIComponent(order.orderNo)}?sync=1`, {
        cache: 'no-store',
        headers: { 'x-silent-paywall': '1' },
      })
      if (!res.ok) return
      const payload = (await res.json()) as { order?: { status: string } }
      const nextStatus = payload?.order?.status
      if (nextStatus === 'settled') {
        notify('支付成功！永久积分已立即到账。', 'success')
        notifyBalanceChanged()
        void update()
        setDetail(null)
        setOrder(null)
      } else if (nextStatus) {
        setOrder((cur) => (cur ? { ...cur, status: nextStatus } : null))
        notify('暂未收到支付回调，请完成支付后稍候或再次查询。', 'info')
      }
    } finally {
      setCheckingOrder(false)
    }
  }

  const matchedPack = order ? QUICK_PACKS.find((p) => p.code === order.planCode) : undefined
  const orderBasePoints = order?.basePoints ?? matchedPack?.basePoints ?? order?.payableFen ?? 0
  const orderBonusPoints = order?.bonusPoints ?? matchedPack?.bonusPoints ?? 0
  const orderTotalPoints = order?.totalPoints ?? (orderBasePoints + orderBonusPoints)

  return (
    <ViewportDialogLayer>
      <div
        className="fixed inset-0 z-[90] flex items-center justify-center overflow-y-auto bg-black/65 p-4 backdrop-blur-sm"
        role="dialog"
        aria-modal="true"
        aria-label="算力积分不足快捷充值"
        onClick={(event) => {
          if (event.target === event.currentTarget) setDetail(null)
        }}
      >
        <div className="my-auto max-h-[90vh] w-full max-w-[640px] overflow-y-auto rounded-[18px] border border-[var(--fos-border-strong)] bg-[var(--fos-bg-3)] p-6 text-[var(--fos-text-1)] shadow-2xl">
          <div className="mb-4 flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] border border-[var(--fos-primary-border)] bg-[var(--fos-primary-soft)] text-[var(--fos-primary-text)]">
                <AppIcon name="diamond" className="h-5 w-5" />
              </span>
              <div>
                <h3 className="text-[17px] font-bold">积分余额不足，快捷充值继续创作</h3>
                <p className="mt-0.5 text-[12px] text-[var(--fos-text-3)]">
                  1 元 = 100 积分 · 全站统一单价 · 充值积分永久有效，当前创作进度完整保留
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setDetail(null)}
              aria-label="关闭"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--fos-text-4)] hover:bg-[var(--fos-fill-mid)] hover:text-[var(--fos-text-1)]"
            >
              <AppIcon name="close" className="h-4 w-4" />
            </button>
          </div>

          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-amber-400/25 bg-amber-500/10 px-3.5 py-2.5 text-[12px] text-amber-200">
            <span>{detail.message || '当前可用积分不足以完成本次生成'}</span>
            {overview ? (
              <span className="font-mono font-semibold tabular-nums">
                当前可用：{overview.balancePoints.toLocaleString('zh-CN')} 积分
              </span>
            ) : null}
          </div>

          {!order ? (
            <div className="space-y-4">
              {loadingOverview ? (
                <div className="py-6 text-center text-[12px] text-[var(--fos-text-4)]">正在加载算力充值档位...</div>
              ) : !activeProvider ? (
                <div className="rounded-[10px] border border-amber-400/30 bg-amber-500/10 px-3.5 py-3 text-[12px] text-amber-200">
                  当前暂未开启线上收款，请联系管理员或扫描下方企业微信服务群二维码处理充值。
                </div>
              ) : (
                <>
                  {/* 3-Tier Credit Packs Side by Side */}
                  <div className="grid gap-3 sm:grid-cols-3">
                    {QUICK_PACKS.map((pack) => {
                      const busy = creatingCode === pack.code
                      return (
                        <button
                          key={pack.code}
                          type="button"
                          disabled={Boolean(creatingCode)}
                          onClick={() => void createQuickOrder(pack.code)}
                          data-testid={`paywall-pack-${pack.code}`}
                          className={`group relative flex flex-col rounded-[14px] border p-4 text-left transition-all hover:brightness-110 disabled:opacity-60 ${
                            pack.recommended
                              ? 'border-[var(--fos-primary-border)] bg-[var(--fos-bg-2)] ring-1 ring-[var(--fos-primary-border)]'
                              : pack.studio
                                ? 'border-[#e6c687]/35 bg-[var(--fos-bg-1)]'
                                : 'border-[var(--fos-border-soft)] bg-[var(--fos-bg-1)]'
                          }`}
                        >
                          <div className="flex min-h-[20px] items-center justify-between gap-1">
                            <span className="text-[12px] font-semibold text-[var(--fos-text-2)]">{pack.title}</span>
                            {pack.badge ? (
                              <span
                                className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                                  pack.recommended
                                    ? 'bg-[var(--fos-primary-soft)] text-[var(--fos-primary-text)]'
                                    : 'bg-[#e6c687]/15 text-[#f3d99f]'
                                }`}
                              >
                                {pack.badge}
                              </span>
                            ) : null}
                          </div>

                          <div className="mt-2.5 font-mono text-[24px] font-bold leading-none tabular-nums text-[var(--fos-text-1)]">
                            ¥{pack.priceYuan.toLocaleString('zh-CN')}
                          </div>

                          <div className="mt-2.5 space-y-0.5 border-t border-[var(--fos-border-soft)] pt-2.5">
                            <div className="font-mono text-[14px] font-bold tabular-nums text-[var(--fos-text-1)]">
                              {pack.totalPoints.toLocaleString('zh-CN')}{' '}
                              <span className="font-sans text-[11px] font-normal text-[var(--fos-text-3)]">积分</span>
                            </div>
                            <div className="text-[11px] text-emerald-300">
                              {pack.bonusPoints > 0
                                ? `+${pack.bonusPoints.toLocaleString('zh-CN')} 赠分`
                                : '基础 1:100 永久有效'}
                            </div>
                          </div>

                          <div
                            className={`mt-3 w-full rounded-[8px] py-1.5 text-center text-[12px] font-semibold ${
                              pack.recommended
                                ? 'bg-[var(--fos-primary-soft)] text-[var(--fos-primary-text)]'
                                : 'bg-white/[0.06] text-[var(--fos-text-2)] group-hover:bg-white/[0.1]'
                            }`}
                          >
                            {busy ? '生成收款码...' : '立即扫码充值'}
                          </div>
                        </button>
                      )
                    })}
                  </div>

                  {/* Compact Custom Amount Row */}
                  <div className="flex flex-wrap items-center gap-2.5 rounded-[12px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-1)] px-4 py-3">
                    <span className="text-[12px] font-semibold text-[var(--fos-text-2)]">自定义金额</span>
                    <div className="flex items-center gap-1.5 rounded-[8px] border border-[var(--fos-border-mid)] bg-[var(--fos-bg-2)] px-2.5 py-1">
                      <span className="text-[13px] font-bold text-[var(--fos-text-2)]">¥</span>
                      <input
                        type="number"
                        min={10}
                        max={50000}
                        step={1}
                        value={customYuan}
                        onChange={(e) => setCustomYuan(e.target.value)}
                        aria-label="自定义充值金额（元）"
                        className="w-[82px] bg-transparent font-mono text-[14px] font-bold tabular-nums text-[var(--fos-text-1)] outline-none"
                      />
                    </div>
                    <span className="text-[12px] text-[var(--fos-text-3)]">
                      = {isCustomAmountValid ? parsedCustomFen.toLocaleString('zh-CN') : '0'} 积分（无加赠）
                    </span>
                    <button
                      type="button"
                      disabled={Boolean(creatingCode) || !isCustomAmountValid}
                      onClick={() => void createQuickOrder('custom_topup', parsedCustomFen)}
                      className="fos-btn fos-btn-soft fos-btn-sm ml-auto"
                    >
                      {creatingCode === 'custom_topup' ? '下单中...' : '自定义充值'}
                    </button>
                  </div>
                </>
              )}
            </div>
          ) : (
            <div className="rounded-[14px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-1)] p-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-[14px] font-bold text-[var(--fos-text-1)]">{order.planName}</div>
                  <div className="mt-0.5 text-[11px] text-emerald-300">
                    {orderBonusPoints > 0
                      ? `基础 ${orderBasePoints.toLocaleString('zh-CN')} + 加赠 ${orderBonusPoints.toLocaleString('zh-CN')} = +${orderTotalPoints.toLocaleString('zh-CN')} 永久积分`
                      : `到账 +${orderTotalPoints.toLocaleString('zh-CN')} 永久积分`}
                  </div>
                </div>
                <span className="font-mono text-[20px] font-bold tabular-nums text-[var(--fos-primary-text)]">
                  ¥{(order.payableFen / 100).toLocaleString('zh-CN', { minimumFractionDigits: order.payableFen % 100 === 0 ? 0 : 2 })}
                </span>
              </div>
              <div className="mt-1 font-mono text-[11px] text-[var(--fos-text-4)]">订单号：{order.orderNo}</div>

              {order.provider === 'mock' ? (
                <div className="mt-4 flex gap-2">
                  <button
                    type="button"
                    disabled={simulating}
                    onClick={() => void simulateMockPay()}
                    className="fos-btn fos-btn-primary flex-1"
                  >
                    {simulating ? '结算中...' : '模拟支付成功'}
                  </button>
                  <button type="button" onClick={() => setOrder(null)} className="fos-btn fos-btn-ghost">
                    返回
                  </button>
                </div>
              ) : (
                <>
                  {order.qrCodeUrl ? (
                    <div className="mt-4 flex flex-col items-center gap-2.5 rounded-[12px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)] px-4 py-4 text-center">
                      <div className="rounded-[10px] bg-white p-2 shadow-sm">
                        <QrCodeCanvas value={order.qrCodeUrl} size={208} />
                      </div>
                      <div className="text-[12px] font-medium text-[var(--fos-text-2)]">
                        {resolveScanPrompt(order.provider)}
                      </div>
                    </div>
                  ) : order.checkoutUrl && /^https?:\/\//.test(order.checkoutUrl) ? (
                    <a
                      href={order.checkoutUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="fos-btn fos-btn-primary mt-3 w-full justify-center"
                    >
                      打开支付页面完成付款
                    </a>
                  ) : null}

                  <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--fos-text-3)]">
                    <span>支付完成后自动到账并关闭弹窗...</span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={checkingOrder}
                        onClick={() => void checkOrderStatusNow()}
                        className="fos-btn fos-btn-soft fos-btn-sm"
                      >
                        {checkingOrder ? '查询中...' : '我已支付，立即查询'}
                      </button>
                      <button type="button" onClick={() => setOrder(null)} className="fos-btn fos-btn-ghost fos-btn-sm">
                        返回重选
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {error ? (
            <div className="mt-3 rounded-[8px] border border-red-400/30 bg-red-500/10 px-3 py-2 text-[12px] text-red-200">
              {error}
            </div>
          ) : null}

          {session?.user?.role !== 'super_admin' ? (
            <CreditRedeemCard
              compact
              onRedeemed={(res) => {
                setOverview((cur) => (cur ? { ...cur, balancePoints: res.balanceAfterPoints } : cur))
                void update()
                if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current)
                closeTimerRef.current = window.setTimeout(() => {
                  setDetail(null)
                  setOrder(null)
                }, 1100)
              }}
            />
          ) : null}

          <SupportGroupQrCard qr={overview?.supportGroupQr} variant="compact" />

          <div className="mt-4 flex items-center justify-between border-t border-[var(--fos-border-soft)] pt-3 text-[12px]">
            <Link
              href={{ pathname: '/billing' }}
              onClick={() => setDetail(null)}
              className="text-[var(--fos-primary-text)] hover:underline"
            >
              前往算力充值中心 →
            </Link>
            <button type="button" onClick={() => setDetail(null)} className="fos-btn fos-btn-ghost fos-btn-sm">
              稍后再说
            </button>
          </div>
        </div>
      </div>
    </ViewportDialogLayer>
  )
}
