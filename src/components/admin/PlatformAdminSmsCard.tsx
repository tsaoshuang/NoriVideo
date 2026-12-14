'use client'

import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { AdminAlert, AdminHealthBadge } from '@/components/admin/PlatformAdminShell'
import { AppIcon, Eye, EyeOff } from '@/components/ui/icons'
import { apiFetch } from '@/lib/api-fetch'
import { readApiErrorMessage } from '@/lib/api/read-error-message'

interface SmsGatewayStatus {
  provider: 'aliyun_dypns' | 'sandbox'
  enabled: boolean
  source: 'database' | 'env' | 'none'
  publicConfig: {
    accessKeyId?: string | null
    signName?: string | null
    templateCode?: string | null
    endpoint?: string | null
  }
  secretStatus: Record<string, { configured: boolean; masked: string }>
  lastProbeStatus: string | null
  lastProbeAt: string | null
  lastProbeError: string | null
  updatedAt: string | null
}

const DEFAULT_SIGN_NAMES = [
  '恒创联众',
  '恒创联众科技',
  '北京恒创联众',
  '恒锐创岳',
  '恒锐创岳科技',
  '北京恒锐创岳',
]

const DEFAULT_TEMPLATES = [
  { code: '100001', label: '100001 · 登录 / 注册（默认）' },
  { code: '100002', label: '100002 · 修改绑定手机号' },
  { code: '100003', label: '100003 · 重置密码' },
  { code: '100004', label: '100004 · 绑定新手机号' },
  { code: '100005', label: '100005 · 验证绑定手机号' },
]

export function PlatformAdminSmsCard() {
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [probing, setProbing] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const [gateway, setGateway] = useState<SmsGatewayStatus | null>(null)
  const [enabled, setEnabled] = useState(false)
  const [accessKeyId, setAccessKeyId] = useState('')
  const [accessKeySecret, setAccessKeySecret] = useState('')
  const [showSecret, setShowSecret] = useState(false)
  const [signName, setSignName] = useState('恒创联众')
  const [templateCode, setTemplateCode] = useState('100001')
  const [endpoint, setEndpoint] = useState('dypnsapi.aliyuncs.com')
  const [testPhone, setTestPhone] = useState('')

  const applyGateway = useCallback((rows: SmsGatewayStatus[]) => {
    const aliyun = rows.find((item) => item.provider === 'aliyun_dypns') || null
    setGateway(aliyun)
    if (!aliyun) return
    setEnabled(Boolean(aliyun.enabled))
    setAccessKeyId(String(aliyun.publicConfig?.accessKeyId || ''))
    setSignName(String(aliyun.publicConfig?.signName || '恒创联众'))
    setTemplateCode(String(aliyun.publicConfig?.templateCode || '100001'))
    setEndpoint(String(aliyun.publicConfig?.endpoint || 'dypnsapi.aliyuncs.com'))
    setAccessKeySecret('')
  }, [])

  const loadConfig = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = await apiFetch('/api/admin/sms/config', { cache: 'no-store' })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '加载短信网关配置失败'))
      const data = (await res.json()) as { gateways?: SmsGatewayStatus[] }
      applyGateway(Array.isArray(data.gateways) ? data.gateways : [])
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载短信网关配置失败')
    } finally {
      setLoading(false)
    }
  }, [applyGateway])

  useEffect(() => { void loadConfig() }, [loadConfig])

  const handleSave = async (event: FormEvent) => {
    event.preventDefault()
    if (saving) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const res = await apiFetch('/api/admin/sms/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'aliyun_dypns',
          enabled,
          publicConfig: {
            accessKeyId: accessKeyId.trim(),
            signName: signName.trim() || '恒创联众',
            templateCode: templateCode.trim() || '100001',
            endpoint: endpoint.trim() || 'dypnsapi.aliyuncs.com',
          },
          secrets: accessKeySecret.trim() ? { accessKeySecret: accessKeySecret.trim() } : {},
        }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '保存短信网关配置失败'))
      const data = (await res.json()) as { gateways?: SmsGatewayStatus[] }
      applyGateway(Array.isArray(data.gateways) ? data.gateways : [])
      setNotice('阿里云短信认证网关配置已加密落库并热加载生效。')
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存短信网关配置失败')
    } finally {
      setSaving(false)
    }
  }

  const handleProbe = async () => {
    if (probing) return
    const cleanPhone = testPhone.trim()
    if (!/^1[3-9]\d{9}$/.test(cleanPhone)) {
      setError('请输入有效的 11 位中国大陆测试手机号。')
      return
    }
    setProbing(true)
    setError('')
    setNotice('')
    try {
      const res = await apiFetch('/api/admin/sms/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'aliyun_dypns',
          testPhone: cleanPhone,
        }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '发送测试短信失败'))
      const data = (await res.json()) as { probe?: { ok: boolean; message: string } }
      if (data.probe?.ok) {
        setNotice(data.probe.message)
      } else {
        setError(data.probe?.message || '探活发送失败')
      }
      await loadConfig()
    } catch (err) {
      setError(err instanceof Error ? err.message : '发送测试短信失败')
    } finally {
      setProbing(false)
    }
  }

  const secretMeta = gateway?.secretStatus?.accessKeySecret
  const probeStatus = gateway?.lastProbeStatus === 'ok'
    ? 'healthy'
    : gateway?.lastProbeStatus === 'failed'
      ? 'unhealthy'
      : undefined
  const sourceLabel = gateway?.source === 'database'
    ? '数据库加密配置'
    : gateway?.source === 'env'
      ? '.env 环境变量兜底'
      : '未配置'

  return (
    <section className="nori-admin-panel mt-5" data-testid="admin-sms-gateway-card">
      <div className="nori-admin-panel-head">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2>短信认证网关（阿里云 Dypnsapi）</h2>
            <span className="nori-admin-pill">{sourceLabel}</span>
            <AdminHealthBadge status={probeStatus} missingLabel="未探活" />
          </div>
          <p>
            用于个人账号注册与手机验证码登录；AccessKey Secret 采用 AES-256-GCM 加密存库并通过 Redis 实时热更新，留空或保留掩码不会覆盖已存密钥。
          </p>
        </div>
        <label className="inline-flex cursor-pointer items-center gap-2 text-[12px] font-medium text-white">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            disabled={loading || saving}
          />
          <span>{enabled ? '已启用真实发信' : '未启用（非生产退回沙箱）'}</span>
        </label>
      </div>

      <div className="nori-admin-panel-body space-y-4">
        {error ? <AdminAlert tone="error" onDismiss={() => setError('')}>{error}</AdminAlert> : null}
        {notice ? <AdminAlert tone="success" onDismiss={() => setNotice('')}>{notice}</AdminAlert> : null}
        {gateway?.lastProbeStatus === 'failed' && gateway.lastProbeError ? (
          <div className="rounded-lg border border-amber-400/25 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-200">
            上次探活异常：{gateway.lastProbeError}
          </div>
        ) : null}

        <form onSubmit={(e) => void handleSave(e)} className="space-y-4">
          <div className="grid gap-3 md:grid-cols-2">
            <label className="space-y-1 text-[12px]">
              <span className="text-white/70">AccessKey ID</span>
              <input
                type="text"
                value={accessKeyId}
                onChange={(e) => setAccessKeyId(e.target.value)}
                disabled={loading || saving}
                placeholder="LTAI5t..."
                className="fos-input w-full font-mono"
              />
            </label>
            <label className="space-y-1 text-[12px]">
              <span className="text-white/70">
                AccessKey Secret {secretMeta?.configured ? `（已保存：${secretMeta.masked}）` : ''}
              </span>
              <div className="relative">
                <input
                  type={showSecret ? 'text' : 'password'}
                  value={accessKeySecret}
                  onChange={(e) => setAccessKeySecret(e.target.value)}
                  disabled={loading || saving}
                  placeholder={secretMeta?.configured ? '留空保持原加密密钥不变' : '请输入 RAM 子账号 AccessKey Secret'}
                  className="fos-input w-full pr-9 font-mono"
                />
                <button
                  type="button"
                  onClick={() => setShowSecret((prev) => !prev)}
                  disabled={loading || saving}
                  aria-label={showSecret ? '隐藏密钥' : '显示密钥'}
                  aria-pressed={showSecret}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-white/50 hover:text-white"
                >
                  {showSecret ? <EyeOff size={14} strokeWidth={1.5} aria-hidden="true" /> : <Eye size={14} strokeWidth={1.5} aria-hidden="true" />}
                </button>
              </div>
            </label>
            <label className="space-y-1 text-[12px]">
              <span className="text-white/70">短信签名（SignName）</span>
              <input
                type="text"
                value={signName}
                onChange={(e) => setSignName(e.target.value)}
                disabled={loading || saving}
                placeholder="恒创联众"
                className="fos-input w-full"
              />
              <div className="flex flex-wrap gap-1 pt-1">
                {DEFAULT_SIGN_NAMES.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setSignName(preset)}
                    className={`rounded border px-2 py-0.5 text-[11px] transition ${
                      signName === preset
                        ? 'border-indigo-400/50 bg-indigo-500/20 text-indigo-200'
                        : 'border-white/10 bg-white/[0.03] text-white/60 hover:text-white'
                    }`}
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-[12px]">
                <span className="text-white/70">模板编码（TemplateCode）</span>
                <select
                  value={templateCode}
                  onChange={(e) => setTemplateCode(e.target.value)}
                  disabled={loading || saving}
                  className="fos-input w-full"
                >
                  {DEFAULT_TEMPLATES.map((tpl) => (
                    <option key={tpl.code} value={tpl.code}>{tpl.label}</option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-[12px]">
                <span className="text-white/70">服务接入点（Endpoint）</span>
                <input
                  type="text"
                  value={endpoint}
                  onChange={(e) => setEndpoint(e.target.value)}
                  disabled={loading || saving}
                  placeholder="dypnsapi.aliyuncs.com"
                  className="fos-input w-full font-mono"
                />
              </label>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-4">
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="tel"
                inputMode="numeric"
                maxLength={11}
                value={testPhone}
                onChange={(e) => setTestPhone(e.target.value.replace(/\D/g, '').slice(0, 11))}
                placeholder="输入 11 位测试手机号"
                disabled={loading || probing}
                className="fos-input w-[200px] py-1.5 font-mono text-[12px]"
              />
              <button
                type="button"
                disabled={loading || probing || testPhone.length !== 11}
                onClick={() => void handleProbe()}
                className="fos-btn fos-btn-ghost fos-btn-sm"
              >
                <AppIcon name={probing ? 'loader' : 'sparkles'} className={`mr-1.5 h-3.5 w-3.5${probing ? ' animate-spin' : ''}`} />
                {probing ? '发送中…' : '发送测试短信探活'}
              </button>
            </div>

            <button type="submit" disabled={loading || saving} className="fos-btn fos-btn-primary fos-btn-sm">
              <AppIcon name={saving ? 'loader' : 'check'} className={`mr-1.5 h-3.5 w-3.5${saving ? ' animate-spin' : ''}`} />
              {saving ? '保存中…' : '保存短信网关配置'}
            </button>
          </div>
        </form>
      </div>
    </section>
  )
}
