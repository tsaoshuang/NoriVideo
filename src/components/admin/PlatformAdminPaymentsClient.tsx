'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { AdminAlert, AdminLoading, AdminMetric, AdminSearch, PlatformAdminShell } from '@/components/admin/PlatformAdminShell'
import { PlatformAdminSupportQrCard } from '@/components/admin/PlatformAdminSupportQrCard'
import { AppIcon, Eye, EyeOff } from '@/components/ui/icons'
import { apiFetch } from '@/lib/api-fetch'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import { copyTextToClipboard } from '@/lib/ui/clipboard'
import { notify } from '@/lib/ui/feedback'

type AdminPaymentProviderId = 'lakala' | 'alipay' | 'wechat' | 'mock'

function SecretInputField({
  value,
  onChange,
  placeholder,
}: {
  value: string
  onChange: (next: string) => void
  placeholder?: string
}) {
  const [visible, setVisible] = useState(false)
  return (
    <div className="relative mt-1">
      <input
        type={visible ? 'text' : 'password'}
        className="fos-input pr-8 font-mono"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
      />
      <button
        type="button"
        onClick={() => setVisible((prev) => !prev)}
        aria-label={visible ? '隐藏密钥' : '显示密钥'}
        aria-pressed={visible}
        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-white/50 hover:text-white"
      >
        {visible ? <EyeOff size={14} strokeWidth={1.5} aria-hidden="true" /> : <Eye size={14} strokeWidth={1.5} aria-hidden="true" />}
      </button>
    </div>
  )
}

interface GatewayStatus {
  provider: AdminPaymentProviderId
  enabled: boolean
  sandbox: boolean
  source: string
  publicConfig: Record<string, string | boolean | null>
  secretStatus: Record<string, { configured: boolean; masked: string }>
  lastProbeStatus: string | null
  lastProbeAt: string | null
  lastProbeError: string | null
  updatedAt: string | null
}

interface AdminOrderRow {
  id: string
  orderNo: string
  planCode: string
  orderKind: string
  provider: string
  status: string
  grossFen: number
  prorationCreditFen: number
  payableFen: number
  providerTradeNo: string | null
  paidAt: string | null
  settledAt: string | null
  createdAt: string
  user: {
    id: string
    name: string
    phoneMasked: string | null
    membershipTier: string
  }
  refunds: Array<{
    refundNo: string
    amountFen: number
    status: string
    reason: string | null
  }>
}

function formatFen(fen: number) {
  return `¥${(fen / 100).toFixed(2)}`
}

const ORDER_STATUS_LABELS: Record<string, { text: string; cls: string }> = {
  pending: { text: '待支付', cls: 'border-amber-400/30 bg-amber-500/10 text-amber-300' },
  paid: { text: '已支付处理中', cls: 'border-sky-400/30 bg-sky-500/10 text-sky-300' },
  settled: { text: '已生效', cls: 'border-emerald-400/30 bg-emerald-500/10 text-emerald-300' },
  refunded: { text: '已退款', cls: 'border-zinc-400/30 bg-zinc-500/10 text-zinc-300' },
  closed: { text: '已关闭', cls: 'border-zinc-500/30 bg-zinc-500/10 text-zinc-400' },
  failed: { text: '失败', cls: 'border-red-400/30 bg-red-500/10 text-red-300' },
}

const ORDER_KIND_LABELS: Record<string, string> = {
  membership_monthly: '月度会员',
  membership_yearly: '年度会员',
  credit_pack: '永久加油包',
  seat_addon: '团队增购席位',
}

const PROVIDER_LABELS: Record<string, string> = {
  lakala: '拉卡拉聚合支付',
  alipay: '支付宝',
  wechat: '微信支付',
  mock: '沙箱 Mock',
}

export function PlatformAdminPaymentsClient() {
  const [gateways, setGateways] = useState<GatewayStatus[]>([])
  const [orders, setOrders] = useState<AdminOrderRow[]>([])
  const [orderSummary, setOrderSummary] = useState({ settledCount: 0, settledFen: 0 })
  const [orderTotal, setOrderTotal] = useState(0)
  const [statusFilter, setStatusFilter] = useState('all')
  const [providerFilter, setProviderFilter] = useState('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [loadingOrders, setLoadingOrders] = useState(true)
  const [error, setError] = useState('')
  const orderReqSeqRef = useRef(0)
  const [savingProvider, setSavingProvider] = useState('')
  const [probingProvider, setProbingProvider] = useState('')
  const [reconReports, setReconReports] = useState<Array<{
    id: string
    reportDate: string
    provider: string
    platformOrders: number
    platformFen: number
    providerOrders: number
    providerFen: number
    discrepancyCount: number
    status: string
    notes: string | null
  }>>([])
  const [runningRecon, setRunningRecon] = useState(false)
  const [reconDate, setReconDate] = useState('')
  const [refundTarget, setRefundTarget] = useState<AdminOrderRow | null>(null)
  const [refundReason, setRefundReason] = useState('')
  const [refunding, setRefunding] = useState(false)

  // Editable form state keyed by provider
  const [drafts, setDrafts] = useState<Record<string, {
    enabled: boolean
    sandbox: boolean
    publicConfig: Record<string, string>
    secrets: Record<string, string>
  }>>({})

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchQuery.trim())
    }, 250)
    return () => window.clearTimeout(timer)
  }, [searchQuery])

  const loadGatewaysAndRecon = useCallback(async () => {
    setLoading(true)
    try {
      const [cfgRes, reconRes] = await Promise.all([
        apiFetch('/api/admin/payments/config', { cache: 'no-store' }),
        apiFetch('/api/admin/payments/reconciliation', { cache: 'no-store' }),
      ])
      if (!cfgRes.ok) throw new Error(await readApiErrorMessage(cfgRes, '加载支付网关配置失败'))

      const cfgJson = (await cfgRes.json()) as { gateways: GatewayStatus[] }
      const reconJson = reconRes.ok ? ((await reconRes.json()) as { reports?: typeof reconReports }) : { reports: [] }

      setGateways(cfgJson.gateways)
      setReconReports(reconJson.reports || [])

      setDrafts(() => {
        const next: Record<string, {
          enabled: boolean
          sandbox: boolean
          publicConfig: Record<string, string>
          secrets: Record<string, string>
        }> = {}
        for (const gw of cfgJson.gateways) {
          const pub: Record<string, string> = {}
          for (const [k, v] of Object.entries(gw.publicConfig || {})) {
            if (typeof v === 'string') pub[k] = v
          }
          next[gw.provider] = {
            enabled: gw.enabled,
            sandbox: gw.sandbox,
            publicConfig: pub,
            secrets: {},
          }
        }
        return next
      })
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载支付网关配置失败')
    } finally {
      setLoading(false)
    }
  }, [])

  const loadOrders = useCallback(async () => {
    const reqId = ++orderReqSeqRef.current
    setLoadingOrders(true)
    try {
      const params = new URLSearchParams({
        page: String(page),
        pageSize: '15',
        ...(statusFilter !== 'all' ? { status: statusFilter } : {}),
        ...(providerFilter !== 'all' ? { provider: providerFilter } : {}),
        ...(debouncedSearch ? { q: debouncedSearch } : {}),
      })
      const ordRes = await apiFetch(`/api/admin/payments/orders?${params.toString()}`, { cache: 'no-store' })
      if (!ordRes.ok) throw new Error(await readApiErrorMessage(ordRes, '加载支付订单失败'))
      if (reqId !== orderReqSeqRef.current) return

      const ordJson = (await ordRes.json()) as {
        orders: AdminOrderRow[]
        total: number
        summary: { settledCount: number; settledFen: number }
      }
      setOrders(ordJson.orders)
      setOrderTotal(ordJson.total)
      setOrderSummary(ordJson.summary)
      setError('')
    } catch (err) {
      if (reqId !== orderReqSeqRef.current) return
      setError(err instanceof Error ? err.message : '加载支付订单失败')
    } finally {
      if (reqId === orderReqSeqRef.current) {
        setLoadingOrders(false)
      }
    }
  }, [page, providerFilter, debouncedSearch, statusFilter])

  const loadAll = useCallback(async () => {
    await Promise.all([loadGatewaysAndRecon(), loadOrders()])
  }, [loadGatewaysAndRecon, loadOrders])

  useEffect(() => {
    void loadGatewaysAndRecon()
  }, [loadGatewaysAndRecon])

  useEffect(() => {
    void loadOrders()
  }, [loadOrders])

  useEffect(() => {
    if (!refundTarget) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !refunding) {
        setRefundTarget(null)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [refundTarget, refunding])

  const updateDraftPublic = (provider: string, key: string, value: string) => {
    setDrafts((cur) => ({
      ...cur,
      [provider]: {
        ...(cur[provider] || { enabled: false, sandbox: false, publicConfig: {}, secrets: {} }),
        publicConfig: {
          ...(cur[provider]?.publicConfig || {}),
          [key]: value,
        },
      },
    }))
  }

  const updateDraftSecret = (provider: string, key: string, value: string) => {
    setDrafts((cur) => ({
      ...cur,
      [provider]: {
        ...(cur[provider] || { enabled: false, sandbox: false, publicConfig: {}, secrets: {} }),
        secrets: {
          ...(cur[provider]?.secrets || {}),
          [key]: value,
        },
      },
    }))
  }

  const saveGateway = async (provider: AdminPaymentProviderId) => {
    const draft = drafts[provider]
    if (!draft) return
    setSavingProvider(provider)
    try {
      const response = await apiFetch('/api/admin/payments/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider,
          enabled: draft.enabled,
          sandbox: draft.sandbox,
          publicConfig: draft.publicConfig,
          secrets: draft.secrets,
        }),
      })
      if (!response.ok) throw new Error(await readApiErrorMessage(response, '保存网关配置失败'))
      notify(`已保存 ${provider.toUpperCase()} 配置并热生效`, 'success')
      await loadAll()
    } catch (err) {
      notify(err instanceof Error ? err.message : '保存失败', 'error')
    } finally {
      setSavingProvider('')
    }
  }

  const probeGateway = async (provider: AdminPaymentProviderId) => {
    setProbingProvider(provider)
    try {
      const response = await apiFetch('/api/admin/payments/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider }),
      })
      if (!response.ok) throw new Error(await readApiErrorMessage(response, '探测失败'))
      const data = (await response.json()) as { probe: { ok: boolean; latencyMs: number; message: string } }
      notify(`${data.probe.message} (${data.probe.latencyMs}ms)`, data.probe.ok ? 'success' : 'error')
      await loadAll()
    } catch (err) {
      notify(err instanceof Error ? err.message : '探测失败', 'error')
    } finally {
      setProbingProvider('')
    }
  }

  const enabledCount = gateways.filter((g) => g.enabled).length

  return (
    <PlatformAdminShell
      active="payments"
      eyebrow="用户与财务"
      title="支付与订单"
      description="免重启加密配置拉卡拉聚合支付（收银台 / 主扫）、支付宝 RSA2、微信支付 API v3 与沙箱支付凭据，并核对全平台收款订单。"
      actions={(
        <button type="button" onClick={() => void loadAll()} disabled={loading} className="fos-btn fos-btn-ghost">
          <AppIcon name="refresh" className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          刷新
        </button>
      )}
    >
      <div className="nori-admin-metrics">
        <AdminMetric label="已启用支付通道" value={`${enabledCount} / ${gateways.length || 4}`} icon="unplug" />
        <AdminMetric label="累计成交订单" value={orderSummary.settledCount} icon="badgeCheck" />
        <AdminMetric label="累计实收金额" value={formatFen(orderSummary.settledFen)} icon="coins" />
        <AdminMetric label="当前检索结果" value={orderTotal} icon="chart" />
      </div>

      {error ? <AdminAlert tone="error">{error}</AdminAlert> : null}

      {/* Enterprise WeCom Support Group QR Configuration */}
      <PlatformAdminSupportQrCard />

      {/* Gateway Hot-Config Cards */}
      <section className="grid gap-4 lg:grid-cols-2">
        {gateways.map((gw) => {
          const draft = drafts[gw.provider] || {
            enabled: gw.enabled,
            sandbox: gw.sandbox,
            publicConfig: {},
            secrets: {},
          }
          const title =
            gw.provider === 'lakala'
              ? '拉卡拉聚合支付（V3 收银台 / 主扫）'
              : gw.provider === 'alipay'
                ? '支付宝（Alipay RSA2）'
                : gw.provider === 'wechat'
                  ? '微信支付（API v3 Native）'
                  : '本地 Mock 支付沙箱'

          return (
            <div key={gw.provider} className="nori-admin-panel flex flex-col justify-between p-5" data-testid={`admin-payment-card-${gw.provider}`}>
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-[15px] font-bold">{title}</h3>
                    <p className="text-[11px] nori-admin-muted">配置来源：{gw.source}</p>
                  </div>
                  <div className="flex items-center gap-3">
                    {gw.provider === 'lakala' ? (
                      <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-amber-200/85">
                        <input
                          type="checkbox"
                          checked={draft.sandbox}
                          onChange={(e) => setDrafts((cur) => ({
                            ...cur,
                            [gw.provider]: { ...draft, sandbox: e.target.checked },
                          }))}
                        />
                        测试环境
                      </label>
                    ) : null}
                    <label className="flex cursor-pointer items-center gap-1.5 text-[12px] font-semibold">
                      <input
                        type="checkbox"
                        checked={draft.enabled}
                        onChange={(e) => setDrafts((cur) => ({
                          ...cur,
                          [gw.provider]: { ...draft, enabled: e.target.checked },
                        }))}
                      />
                      启用
                    </label>
                  </div>
                </div>

                {gw.provider === 'lakala' ? (
                  <>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="block text-[11px]">
                        <span className="nori-admin-muted">应用编号（AppID）</span>
                        <input
                          className="fos-input mt-1 font-mono"
                          value={draft.publicConfig.appId || ''}
                          onChange={(e) => updateDraftPublic('lakala', 'appId', e.target.value)}
                          placeholder="如 OP00000003"
                        />
                      </label>
                      <label className="block text-[11px]">
                        <span className="nori-admin-muted">证书序列号（serial_no）</span>
                        <input
                          className="fos-input mt-1 font-mono"
                          value={draft.publicConfig.serialNo || ''}
                          onChange={(e) => updateDraftPublic('lakala', 'serialNo', e.target.value)}
                          placeholder="接入方 cer 证书序列号"
                        />
                      </label>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="block text-[11px]">
                        <span className="nori-admin-muted">商户号（merchant_no）</span>
                        <input
                          className="fos-input mt-1 font-mono"
                          value={draft.publicConfig.merchantNo || ''}
                          onChange={(e) => updateDraftPublic('lakala', 'merchantNo', e.target.value)}
                          placeholder="822xxxxxxxxxxxx"
                        />
                      </label>
                      <label className="block text-[11px]">
                        <span className="nori-admin-muted">终端号（term_no）</span>
                        <input
                          className="fos-input mt-1 font-mono"
                          value={draft.publicConfig.termNo || ''}
                          onChange={(e) => updateDraftPublic('lakala', 'termNo', e.target.value)}
                          placeholder="如 A1125645"
                        />
                      </label>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="block text-[11px]">
                        <span className="nori-admin-muted">接入模式</span>
                        <select
                          className="fos-input mt-1"
                          value={draft.publicConfig.productMode || 'cashier'}
                          onChange={(e) => updateDraftPublic('lakala', 'productMode', e.target.value)}
                        >
                          <option value="cashier">聚合收银台（微信/支付宝一码通 · 推荐）</option>
                          <option value="preorder">聚合主扫（Labs 预下单直连）</option>
                        </select>
                      </label>
                      {draft.publicConfig.productMode === 'preorder' ? (
                        <label className="block text-[11px]">
                          <span className="nori-admin-muted">主扫钱包类型（account_type）</span>
                          <select
                            className="fos-input mt-1"
                            value={draft.publicConfig.accountType || 'WECHAT'}
                            onChange={(e) => updateDraftPublic('lakala', 'accountType', e.target.value)}
                          >
                            <option value="WECHAT">微信支付（WECHAT）</option>
                            <option value="ALIPAY">支付宝（ALIPAY）</option>
                            <option value="UQRCODEPAY">银联云闪付（UQRCODEPAY）</option>
                          </select>
                        </label>
                      ) : (
                        <label className="block text-[11px]">
                          <span className="nori-admin-muted">网关地址（留空自动匹配）</span>
                          <input
                            className="fos-input mt-1 font-mono"
                            value={draft.publicConfig.gatewayUrl || ''}
                            onChange={(e) => updateDraftPublic('lakala', 'gatewayUrl', e.target.value)}
                            placeholder={draft.sandbox ? 'https://test.wsmsd.cn/sit' : 'https://s2.lakala.com'}
                          />
                        </label>
                      )}
                    </div>
                    <label className="block text-[11px]">
                      <span className="nori-admin-muted">
                        请求加签私钥证书（.pem） {gw.secretStatus.privateKey?.configured ? `· 已存 ${gw.secretStatus.privateKey.masked}` : '· 未配置'}
                      </span>
                      <textarea
                        rows={3}
                        className="fos-input mt-1 font-mono text-[11px]"
                        value={draft.secrets.privateKey || ''}
                        onChange={(e) => updateDraftSecret('lakala', 'privateKey', e.target.value)}
                        placeholder="粘贴 -----BEGIN PRIVATE KEY----- ... 完整 PEM 内容（留空保持已存私钥不变）"
                      />
                    </label>
                    <label className="block text-[11px]">
                      <span className="nori-admin-muted">
                        通知验签证书（lkl-apigw-v2.cer） {gw.secretStatus.platformCert?.configured ? `· 已存 ${gw.secretStatus.platformCert.masked}` : '· 未配置'}
                      </span>
                      <textarea
                        rows={3}
                        className="fos-input mt-1 font-mono text-[11px]"
                        value={draft.secrets.platformCert || ''}
                        onChange={(e) => updateDraftSecret('lakala', 'platformCert', e.target.value)}
                        placeholder="粘贴 -----BEGIN CERTIFICATE----- ... 完整 .cer 内容（留空保持已存证书不变）"
                      />
                    </label>
                    <label className="block text-[11px]">
                      <span className="nori-admin-muted">
                        国密 SM4Key（选填） {gw.secretStatus.sm4Key?.configured ? `· 已存 ${gw.secretStatus.sm4Key.masked}` : ''}
                      </span>
                      <SecretInputField
                        value={draft.secrets.sm4Key || ''}
                        onChange={(val) => updateDraftSecret('lakala', 'sm4Key', val)}
                        placeholder="选填，留空保持不变"
                      />
                    </label>
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1.5 text-[11px]">
                      <span className="truncate font-mono text-white/65">
                        回调地址：https://lanmiaoai.com/api/payments/webhooks/lakala
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          void copyTextToClipboard('https://lanmiaoai.com/api/payments/webhooks/lakala').then((ok) => {
                            notify(ok ? '已复制拉卡拉异步回调地址' : '复制失败', ok ? 'success' : 'error')
                          })
                        }}
                        className="shrink-0 text-sky-300 hover:underline"
                      >
                        复制
                      </button>
                    </div>
                  </>
                ) : gw.provider === 'alipay' ? (
                  <>
                    <label className="block text-[11px]">
                      <span className="nori-admin-muted">AppID</span>
                      <input
                        className="fos-input mt-1"
                        value={draft.publicConfig.appId || ''}
                        onChange={(e) => updateDraftPublic('alipay', 'appId', e.target.value)}
                        placeholder="2021xxxxxxxx"
                      />
                    </label>
                    <label className="block text-[11px]">
                      <span className="nori-admin-muted">网关地址</span>
                      <input
                        className="fos-input mt-1"
                        value={draft.publicConfig.gatewayUrl || ''}
                        onChange={(e) => updateDraftPublic('alipay', 'gatewayUrl', e.target.value)}
                        placeholder="https://openapi.alipay.com/gateway.do"
                      />
                    </label>
                    <label className="block text-[11px]">
                      <span className="nori-admin-muted">
                        应用私钥 {gw.secretStatus.privateKey?.configured ? `（已存 ${gw.secretStatus.privateKey.masked}）` : '（未配置）'}
                      </span>
                      <SecretInputField
                        value={draft.secrets.privateKey || ''}
                        onChange={(val) => updateDraftSecret('alipay', 'privateKey', val)}
                        placeholder="留空则保持已存私钥不变"
                      />
                    </label>
                    <label className="block text-[11px]">
                      <span className="nori-admin-muted">
                        支付宝公钥 {gw.secretStatus.alipayPublicKey?.configured ? `（已存 ${gw.secretStatus.alipayPublicKey.masked}）` : '（未配置）'}
                      </span>
                      <SecretInputField
                        value={draft.secrets.alipayPublicKey || ''}
                        onChange={(val) => updateDraftSecret('alipay', 'alipayPublicKey', val)}
                        placeholder="留空则保持已存公钥不变"
                      />
                    </label>
                  </>
                ) : gw.provider === 'wechat' ? (
                  <>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="block text-[11px]">
                        <span className="nori-admin-muted">AppID</span>
                        <input
                          className="fos-input mt-1"
                          value={draft.publicConfig.appId || ''}
                          onChange={(e) => updateDraftPublic('wechat', 'appId', e.target.value)}
                          placeholder="wx..."
                        />
                      </label>
                      <label className="block text-[11px]">
                        <span className="nori-admin-muted">商户号 MchID</span>
                        <input
                          className="fos-input mt-1"
                          value={draft.publicConfig.mchId || ''}
                          onChange={(e) => updateDraftPublic('wechat', 'mchId', e.target.value)}
                          placeholder="16xxxxxxxx"
                        />
                      </label>
                    </div>
                    <label className="block text-[11px]">
                      <span className="nori-admin-muted">商户证书序列号</span>
                      <input
                        className="fos-input mt-1"
                        value={draft.publicConfig.serialNo || ''}
                        onChange={(e) => updateDraftPublic('wechat', 'serialNo', e.target.value)}
                      />
                    </label>
                    <label className="block text-[11px]">
                      <span className="nori-admin-muted">
                        API v3 密钥（32 字节） {gw.secretStatus.apiV3Key?.configured ? `· ${gw.secretStatus.apiV3Key.masked}` : ''}
                      </span>
                      <SecretInputField
                        value={draft.secrets.apiV3Key || ''}
                        onChange={(val) => updateDraftSecret('wechat', 'apiV3Key', val)}
                        placeholder="留空则保持已存密钥"
                      />
                    </label>
                    <label className="block text-[11px]">
                      <span className="nori-admin-muted">
                        商户 API 私钥 {gw.secretStatus.privateKey?.configured ? `· ${gw.secretStatus.privateKey.masked}` : ''}
                      </span>
                      <SecretInputField
                        value={draft.secrets.privateKey || ''}
                        onChange={(val) => updateDraftSecret('wechat', 'privateKey', val)}
                        placeholder="留空则保持已存私钥"
                      />
                    </label>
                  </>
                ) : (
                  <>
                    <p className="text-[12px] leading-relaxed nori-admin-muted">
                      沙箱模拟渠道：用于 QA 与后台端到端闭环验证（支付、重放、并发双付、乱序退款）。生产环境默认需显式开启 `PAYMENT_SANDBOX=true`。
                    </p>
                    <label className="block text-[11px]">
                      <span className="nori-admin-muted">
                        回调签名密钥 {gw.secretStatus.webhookSecret?.configured ? `· ${gw.secretStatus.webhookSecret.masked}` : ''}
                      </span>
                      <SecretInputField
                        value={draft.secrets.webhookSecret || ''}
                        onChange={(val) => updateDraftSecret('mock', 'webhookSecret', val)}
                        placeholder="留空则保持默认"
                      />
                    </label>
                  </>
                )}

                {gw.lastProbeStatus ? (
                  <div className={`rounded px-2.5 py-1.5 text-[11px] ${gw.lastProbeStatus === 'ok' ? 'bg-emerald-500/10 text-emerald-300' : 'bg-red-500/10 text-red-300'}`}>
                    最近探测：{gw.lastProbeStatus === 'ok' ? '通过' : gw.lastProbeError || '失败'}
                  </div>
                ) : null}
              </div>

              <div className="mt-4 flex gap-2 border-t border-white/10 pt-3">
                <button
                  type="button"
                  disabled={savingProvider === gw.provider}
                  onClick={() => void saveGateway(gw.provider)}
                  className="fos-btn fos-btn-primary fos-btn-sm flex-1"
                >
                  {savingProvider === gw.provider ? '保存中...' : '保存并热生效'}
                </button>
                <button
                  type="button"
                  disabled={probingProvider === gw.provider}
                  onClick={() => void probeGateway(gw.provider)}
                  className="fos-btn fos-btn-ghost fos-btn-sm"
                >
                  {probingProvider === gw.provider ? '检测中...' : '连通性检测'}
                </button>
              </div>
            </div>
          )
        })}
      </section>

      {/* Orders Table */}
      <section className="nori-admin-panel">
        <div className="nori-admin-panel-head">
          <div>
            <h2>全平台支付订单流水</h2>
            <p>支持按订单号、流水号、用户昵称与手机号检索。</p>
          </div>
          <AdminSearch
            value={searchQuery}
            onChange={(val) => {
              setPage(1)
              setSearchQuery(val)
            }}
            placeholder="搜索订单号 / 用户 / 手机号"
          />
        </div>

        <div className="nori-admin-toolbar-bar">
          <div className="nori-admin-filter-row">
            <select
              className="fos-input nori-admin-input-dense w-auto"
              value={statusFilter}
              onChange={(e) => { setPage(1); setStatusFilter(e.target.value) }}
              aria-label="订单状态"
            >
              <option value="all">全部状态</option>
              <option value="pending">待支付</option>
              <option value="paid">已支付处理中</option>
              <option value="settled">已生效</option>
              <option value="refunded">已退款</option>
              <option value="closed">已关闭</option>
            </select>
            <select
              className="fos-input nori-admin-input-dense w-auto"
              value={providerFilter}
              onChange={(e) => { setPage(1); setProviderFilter(e.target.value) }}
              aria-label="支付渠道"
            >
              <option value="all">全部渠道</option>
              <option value="lakala">拉卡拉聚合支付</option>
              <option value="alipay">支付宝</option>
              <option value="wechat">微信支付</option>
              <option value="mock">沙箱 Mock</option>
            </select>
          </div>
        </div>

        <div className="overflow-x-auto">
          {loadingOrders ? (
            <div className="p-6"><AdminLoading label="加载订单中..." /></div>
          ) : (
            <table className="w-full text-left text-[12px]">
              <thead className="border-b border-white/10 text-white/60">
                <tr>
                  <th className="px-4 py-3">订单号</th>
                  <th className="px-4 py-3">用户</th>
                  <th className="px-4 py-3">方案</th>
                  <th className="px-4 py-3">类型 / 渠道</th>
                  <th className="px-4 py-3">实付（原价/抵扣）</th>
                  <th className="px-4 py-3">状态</th>
                  <th className="px-4 py-3">时间</th>
                  <th className="px-4 py-3 text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {orders.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-8 text-center text-white/45">暂无匹配订单</td>
                  </tr>
                ) : orders.map((order) => {
                  const st = ORDER_STATUS_LABELS[order.status] || { text: order.status, cls: 'border-white/15 text-white/80' }
                  return (
                    <tr key={order.id} className="border-b border-white/5 hover:bg-white/[0.02]">
                      <td className="px-4 py-3 font-mono text-[11px]">{order.orderNo}</td>
                      <td className="px-4 py-3">
                        <div className="font-semibold">{order.user?.name || '-'}</div>
                        <div className="text-[11px] text-white/50">{order.user?.phoneMasked || '工作区账号'}</div>
                      </td>
                      <td className="px-4 py-3">{order.planCode}</td>
                      <td className="px-4 py-3 text-white/70">
                        {ORDER_KIND_LABELS[order.orderKind] || order.orderKind} · {PROVIDER_LABELS[order.provider] || order.provider}
                      </td>
                      <td className="px-4 py-3">
                        <span className="font-bold">{formatFen(order.payableFen)}</span>
                        {order.prorationCreditFen > 0 ? (
                          <span className="ml-1.5 text-[10px] text-emerald-300">(-{formatFen(order.prorationCreditFen)})</span>
                        ) : null}
                      </td>
                      <td className="px-4 py-3">
                        <span className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] ${st.cls}`}>{st.text}</span>
                        {order.refunds.length > 0 ? (
                          <div className="mt-1 font-mono text-[10px] text-white/45">{order.refunds[0].refundNo}</div>
                        ) : null}
                      </td>
                      <td className="px-4 py-3 text-white/50">
                        {new Date(order.createdAt).toLocaleString('zh-CN')}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {/* ADM-014: Refund action hidden per no-refund business policy */}
                        <span className="text-[11px] text-white/35">-</span>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-white/10 px-4 py-3 text-[12px] text-white/60">
          <span>共 {orderTotal} 条</span>
          <div className="flex gap-2">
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
              disabled={page * 15 >= orderTotal}
              onClick={() => setPage((p) => p + 1)}
              className="fos-btn fos-btn-ghost fos-btn-sm"
            >
              下一页
            </button>
          </div>
        </div>
      </section>

      {/* T+1 Payment Reconciliation Report Panel */}
      <section className="nori-admin-panel overflow-hidden">
        <div className="nori-admin-panel-head">
          <div>
            <h2>每日 T+1 支付渠道账实自动核对</h2>
            <p>每日北京时间 09:30 自动按渠道核对 T-1 账期实付金额、掉单未核销与长短款差异。</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="date"
              aria-label="对账日期"
              value={reconDate}
              onChange={(e) => setReconDate(e.target.value)}
              className="fos-input nori-admin-input-dense w-auto text-[12px]"
            />
            <button
              type="button"
              disabled={runningRecon}
              onClick={() => {
                setRunningRecon(true)
                void apiFetch('/api/admin/payments/reconciliation', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(reconDate ? { reportDate: reconDate } : {}),
                })
                  .then(async (res) => {
                    if (!res.ok) throw new Error(await readApiErrorMessage(res, '执行对账失败'))
                    notify('T+1 渠道对账完成', 'success')
                    await loadAll()
                  })
                  .catch((err) => notify(err instanceof Error ? err.message : '对账失败', 'error'))
                  .finally(() => setRunningRecon(false))
              }}
              className="fos-btn fos-btn-ghost fos-btn-sm"
            >
              <AppIcon name="refresh" className="mr-1.5 h-3.5 w-3.5" />
              {runningRecon ? '对账中...' : '立即执行 T+1 对账'}
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-[12px]">
            <thead className="border-b border-white/10 text-white/60">
              <tr>
                <th className="px-4 py-3">对账日</th>
                <th className="px-4 py-3">渠道</th>
                <th className="px-4 py-3">平台订单 / 金额</th>
                <th className="px-4 py-3">渠道确认 / 金额</th>
                <th className="px-4 py-3">差异笔数 / 结果</th>
              </tr>
            </thead>
            <tbody>
              {reconReports.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center text-white/45">暂无 T+1 对账报告，点击右上角可手动触发执行</td>
                </tr>
              ) : reconReports.map((r) => (
                <tr key={r.id} className="border-b border-white/5">
                  <td className="px-4 py-3 font-mono">{r.reportDate}</td>
                  <td className="px-4 py-3 uppercase">{r.provider}</td>
                  <td className="px-4 py-3 tabular-nums">{r.platformOrders} 单 · {formatFen(r.platformFen)}</td>
                  <td className="px-4 py-3 tabular-nums">{r.providerOrders} 单 · {formatFen(r.providerFen)}</td>
                  <td className="px-4 py-3">
                    <span className={r.status === 'matched' ? 'text-emerald-300' : 'text-red-300'}>
                      {r.status === 'matched' ? '账实相符' : `${r.discrepancyCount} 笔差异`}
                    </span>
                    {r.notes ? <div className="text-[11px] text-white/50">{r.notes}</div> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {refundTarget ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/65 p-4"
          role="dialog"
          aria-modal="true"
          onClick={(event) => {
            if (event.target === event.currentTarget && !refunding) setRefundTarget(null)
          }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault()
              setRefunding(true)
              void apiFetch(`/api/admin/payments/orders/${encodeURIComponent(refundTarget.orderNo)}/refund`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ reason: refundReason.trim() || undefined }),
              })
                .then(async (res) => {
                  if (!res.ok) throw new Error(await readApiErrorMessage(res, '执行原路退款失败'))
                  notify(`订单 ${refundTarget.orderNo} 已全额原路退款，未消耗积分桶与关联订阅已收回`, 'success')
                  setRefundTarget(null)
                  await loadOrders()
                })
                .catch((err) => notify(err instanceof Error ? err.message : '退款失败', 'error'))
                .finally(() => setRefunding(false))
            }}
            className="my-auto max-h-[90vh] w-full max-w-[460px] overflow-y-auto rounded-[16px] border border-amber-400/25 bg-[#121622] p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-[16px] font-bold text-amber-300">确认订单原路全额退款</h3>
              <button type="button" onClick={() => !refunding && setRefundTarget(null)} className="text-white/60 hover:text-white">
                <AppIcon name="close" className="h-4 w-4" />
              </button>
            </div>
            <div className="rounded-[10px] border border-white/10 bg-black/25 p-3 text-[12px] text-white/75 space-y-1">
              <div>订单号：<span className="font-mono text-white">{refundTarget.orderNo}</span></div>
              <div>用户：{refundTarget.user?.name || '-'} · 金额：<strong className="text-amber-300">{formatFen(refundTarget.payableFen)}</strong></div>
              <p className="pt-1 text-[11px] text-white/55">
                全额退款将自动核销收回本单未消耗的剩余积分桶（在途冻结任务保留防套现约束），若命中当期会员/团队订阅将同步降级与冻结超额席位，并触发对应推广佣金全额/按比例回冲。
              </p>
            </div>
            <label className="block space-y-1 text-[12px]">
              <span className="text-white/70">退款原因（可选）</span>
              <input
                type="text"
                value={refundReason}
                onChange={(e) => setRefundReason(e.target.value)}
                placeholder="例如：用户申请七天内未消费退款"
                className="fos-input w-full"
              />
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" disabled={refunding} onClick={() => setRefundTarget(null)} className="fos-btn fos-btn-ghost fos-btn-sm">
                取消
              </button>
              <button type="submit" disabled={refunding} className="fos-btn fos-btn-sm border border-amber-400/40 bg-amber-500/20 text-amber-200 hover:bg-amber-500/30">
                {refunding ? '退款处理中...' : '确认原路退款'}
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </PlatformAdminShell>
  )
}
