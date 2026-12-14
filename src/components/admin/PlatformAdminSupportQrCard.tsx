'use client'

import { useCallback, useEffect, useRef, useState, type ChangeEvent, type ClipboardEvent, type DragEvent } from 'react'
import { AppIcon } from '@/components/ui/icons'
import { apiFetch } from '@/lib/api-fetch'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import { notify } from '@/lib/ui/feedback'

interface AdminSupportGroupQrState {
  enabled: boolean
  configured: boolean
  imageUrl: string | null
  imageKey: string | null
  mimeType: string | null
  fileName: string | null
  title: string
  subtitle: string
  updatedAt: string | null
  updatedBy: string | null
}

const DEFAULT_TITLE = '企业微信服务群'
const DEFAULT_SUBTITLE = '扫码进群 · 充值咨询、发票开具与专属技术支持'

export function PlatformAdminSupportQrCard() {
  const [config, setConfig] = useState<AdminSupportGroupQrState | null>(null)
  const [loading, setLoading] = useState(true)
  const [uploading, setUploading] = useState(false)
  const [savingMeta, setSavingMeta] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [dragActive, setDragActive] = useState(false)
  const [title, setTitle] = useState(DEFAULT_TITLE)
  const [subtitle, setSubtitle] = useState(DEFAULT_SUBTITLE)
  const [enabled, setEnabled] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const applyServerState = useCallback((next: AdminSupportGroupQrState) => {
    setConfig(next)
    setTitle(next.title || DEFAULT_TITLE)
    setSubtitle(next.subtitle || DEFAULT_SUBTITLE)
    setEnabled(Boolean(next.enabled && next.configured))
  }, [])

  const loadConfig = useCallback(async () => {
    setLoading(true)
    try {
      const response = await apiFetch('/api/admin/payments/support-qr', { cache: 'no-store' })
      if (!response.ok) throw new Error(await readApiErrorMessage(response, '加载企业微信服务群二维码配置失败'))
      const data = (await response.json()) as { supportGroupQr?: AdminSupportGroupQrState }
      if (data.supportGroupQr) {
        applyServerState(data.supportGroupQr)
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : '加载企业微信服务群二维码失败', 'error')
    } finally {
      setLoading(false)
    }
  }, [applyServerState])

  useEffect(() => {
    void loadConfig()
  }, [loadConfig])

  const uploadFile = useCallback(async (file: File) => {
    if (!file) return
    if (file.size > 5 * 1024 * 1024) {
      notify('二维码图片不能超过 5MB', 'error')
      return
    }
    setUploading(true)
    try {
      const formData = new FormData()
      formData.append('file', file)
      if (title.trim()) formData.append('title', title.trim())
      if (subtitle.trim()) formData.append('subtitle', subtitle.trim())
      formData.append('enabled', 'true')

      const response = await apiFetch('/api/admin/payments/support-qr', {
        method: 'POST',
        body: formData,
      })
      if (!response.ok) throw new Error(await readApiErrorMessage(response, '上传二维码图片失败'))
      const data = (await response.json()) as { supportGroupQr?: AdminSupportGroupQrState }
      if (data.supportGroupQr) {
        applyServerState(data.supportGroupQr)
      }
      notify('已上传并更新企业微信服务群二维码，所有充值入口已即时生效', 'success')
    } catch (err) {
      notify(err instanceof Error ? err.message : '上传二维码图片失败', 'error')
    } finally {
      setUploading(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }, [applyServerState, subtitle, title])

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (file) void uploadFile(file)
  }

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setDragActive(false)
    const file = event.dataTransfer.files?.[0]
    if (file) void uploadFile(file)
  }

  const handlePaste = (event: ClipboardEvent<HTMLDivElement>) => {
    const items = event.clipboardData?.items
    if (!items) return
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i]
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile()
        if (file) {
          event.preventDefault()
          void uploadFile(file)
          return
        }
      }
    }
  }

  const saveMeta = async (nextEnabledOverride?: boolean) => {
    setSavingMeta(true)
    try {
      const desiredEnabled = typeof nextEnabledOverride === 'boolean' ? nextEnabledOverride : enabled
      const response = await apiFetch('/api/admin/payments/support-qr', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: desiredEnabled,
          title: title.trim() || DEFAULT_TITLE,
          subtitle: subtitle.trim() || DEFAULT_SUBTITLE,
        }),
      })
      if (!response.ok) throw new Error(await readApiErrorMessage(response, '保存二维码展示配置失败'))
      const data = (await response.json()) as { supportGroupQr?: AdminSupportGroupQrState }
      if (data.supportGroupQr) {
        applyServerState(data.supportGroupQr)
      }
      notify('已保存企业微信服务群展示配置并即时生效', 'success')
    } catch (err) {
      notify(err instanceof Error ? err.message : '保存失败', 'error')
    } finally {
      setSavingMeta(false)
    }
  }

  const clearQr = async () => {
    if (!config?.configured) return
    setClearing(true)
    try {
      const response = await apiFetch('/api/admin/payments/support-qr', {
        method: 'DELETE',
      })
      if (!response.ok) throw new Error(await readApiErrorMessage(response, '清除二维码失败'))
      const data = (await response.json()) as { supportGroupQr?: AdminSupportGroupQrState }
      if (data.supportGroupQr) {
        applyServerState(data.supportGroupQr)
      }
      notify('已清除企业微信服务群二维码，充值入口已隐藏展示', 'success')
    } catch (err) {
      notify(err instanceof Error ? err.message : '清除失败', 'error')
    } finally {
      setClearing(false)
    }
  }

  return (
    <section
      className="nori-admin-panel p-5"
      data-testid="admin-support-qr-card"
      onPaste={handlePaste}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-[15px] font-bold">企业微信服务群二维码（充值入口展示）</h3>
            {config?.configured && config.enabled ? (
              <span className="rounded-full border border-emerald-400/30 bg-emerald-500/12 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                展示中
              </span>
            ) : config?.configured ? (
              <span className="rounded-full border border-amber-400/30 bg-amber-500/12 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                已隐藏
              </span>
            ) : (
              <span className="rounded-full border border-white/15 bg-white/[0.05] px-2 py-0.5 text-[10px] text-white/60">
                未上传
              </span>
            )}
          </div>
          <p className="mt-1 text-[12px] nori-admin-muted">
            上传最新企业微信群活码或群二维码后，将同步展示在用户顶栏「积分账户」弹窗、「算力充值」中心及「积分不足」快捷充值弹窗。群码到期时重新上传即可秒级替换。
          </p>
        </div>

        <label className="flex cursor-pointer items-center gap-2 text-[12px] font-semibold">
          <input
            type="checkbox"
            checked={enabled}
            disabled={!config?.configured || savingMeta || uploading}
            onChange={(e) => {
              const nextVal = e.target.checked
              setEnabled(nextVal)
              void saveMeta(nextVal)
            }}
          />
          <span>充值入口启用展示</span>
        </label>
      </div>

      <div className="mt-4 grid gap-5 lg:grid-cols-[240px_1fr]">
        {/* Left: Live QR Preview + Dropzone */}
        <div
          onDragOver={(e) => {
            e.preventDefault()
            setDragActive(true)
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={handleDrop}
          className={`flex flex-col items-center justify-center rounded-xl border border-dashed p-4 text-center transition-colors ${
            dragActive
              ? 'border-sky-400 bg-sky-500/10'
              : 'border-white/15 bg-white/[0.02]'
          }`}
        >
          {loading ? (
            <div className="py-10 text-[12px] nori-admin-muted">加载预览中...</div>
          ) : config?.imageUrl ? (
            <div className="rounded-xl bg-white p-2.5 shadow-md">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={config.imageUrl}
                alt={title}
                data-testid="admin-support-qr-preview"
                className="h-[156px] w-[156px] rounded object-contain"
              />
            </div>
          ) : (
            <div className="flex h-[176px] w-[176px] flex-col items-center justify-center rounded-xl border border-white/10 bg-white/[0.03] px-4 text-[12px] nori-admin-muted">
              <AppIcon name="image" className="mb-2 h-7 w-7 opacity-60" />
              <span>尚未上传二维码</span>
              <span className="mt-1 text-[11px] opacity-70">支持拖拽、点击或直接 Ctrl/⌘+V 粘贴图片</span>
            </div>
          )}

          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={handleFileChange}
            className="hidden"
            data-testid="admin-support-qr-file-input"
          />

          <div className="mt-3 flex w-full items-center justify-center gap-2">
            <button
              type="button"
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
              className="fos-btn fos-btn-primary fos-btn-sm flex-1"
            >
              {uploading ? '上传中...' : config?.configured ? '更换二维码图片' : '上传二维码图片'}
            </button>
            {config?.configured ? (
              <button
                type="button"
                disabled={clearing || uploading}
                onClick={() => void clearQr()}
                className="fos-btn fos-btn-ghost fos-btn-sm text-red-300 hover:text-red-200"
              >
                {clearing ? '清除中...' : '清除'}
              </button>
            ) : null}
          </div>

          <p className="mt-2 text-[10px] nori-admin-muted">
            PNG / JPG / WebP，建议正方形高清图，≤ 5MB
          </p>
        </div>

        {/* Right: Editable Title, Subtitle & Metadata */}
        <div className="flex flex-col justify-between gap-4">
          <div className="space-y-3">
            <label className="block text-[11px]">
              <span className="nori-admin-muted">展示标题（最多 40 字）</span>
              <input
                type="text"
                maxLength={40}
                className="fos-input mt-1"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={DEFAULT_TITLE}
              />
            </label>

            <label className="block text-[11px]">
              <span className="nori-admin-muted">引导说明文案（最多 100 字）</span>
              <textarea
                rows={2}
                maxLength={100}
                className="fos-input mt-1"
                value={subtitle}
                onChange={(e) => setSubtitle(e.target.value)}
                placeholder={DEFAULT_SUBTITLE}
              />
            </label>

            <div className="rounded-lg border border-white/10 bg-white/[0.02] px-3 py-2 text-[11px] nori-admin-muted">
              <div>展示位置：顶栏「积分账户」充值下拉卡 · 「/billing 算力充值」页 · 「余额不足」快捷充值弹窗</div>
              <div className="mt-1">
                {config?.updatedAt
                  ? `最近更新：${new Date(config.updatedAt).toLocaleString('zh-CN')}${config.fileName ? ` · ${config.fileName}` : ''}`
                  : '尚未配置二维码，用户端充值入口暂不显示该卡片'}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              disabled={savingMeta || loading}
              onClick={() => void saveMeta()}
              className="fos-btn fos-btn-soft fos-btn-sm"
            >
              {savingMeta ? '保存中...' : '保存标题与文案'}
            </button>
          </div>
        </div>
      </div>
    </section>
  )
}
