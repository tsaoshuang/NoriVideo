'use client'

import { useEffect, useState } from 'react'
import { ViewportDialogLayer } from '@/components/frameos/ViewportDialogLayer'
import { AppIcon } from '@/components/ui/icons'

export interface SupportGroupQrInfo {
  enabled: boolean
  configured: boolean
  imageUrl: string | null
  title: string
  subtitle: string
  updatedAt: string | null
}

interface SupportGroupQrCardProps {
  qr: SupportGroupQrInfo | null | undefined
  variant?: 'popover' | 'compact' | 'banner'
  onLightboxChange?: (open: boolean) => void
}

export function SupportGroupQrCard({
  qr,
  variant = 'banner',
  onLightboxChange,
}: SupportGroupQrCardProps) {
  const [zoomOpen, setZoomOpen] = useState(false)
  const [imgFailed, setImgFailed] = useState(false)

  useEffect(() => {
    setImgFailed(false)
  }, [qr?.imageUrl])

  useEffect(() => {
    onLightboxChange?.(zoomOpen)
  }, [zoomOpen, onLightboxChange])

  useEffect(() => {
    if (!zoomOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setZoomOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [zoomOpen])

  if (!qr?.enabled || !qr.imageUrl || imgFailed) {
    return null
  }

  const title = qr.title || '企业微信服务群'
  const subtitle = qr.subtitle || '扫码进群 · 充值咨询、发票开具与专属技术支持'

  const lightbox = zoomOpen ? (
    <ViewportDialogLayer>
      <div
        className="fixed inset-0 z-[120] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          if (event.target === event.currentTarget) setZoomOpen(false)
        }}
      >
        <div
          className="w-full max-w-[340px] rounded-[18px] border border-[var(--fos-border-strong)] bg-[var(--fos-bg-3)] p-6 text-center text-[var(--fos-text-1)] shadow-2xl"
          onClick={(event) => event.stopPropagation()}
        >
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-left">
              <span className="inline-flex h-2 w-2 rounded-full bg-[var(--fos-success)]" />
              <h4 className="text-[15px] font-bold text-[var(--fos-text-1)]">{title}</h4>
            </div>
            <button
              type="button"
              onClick={() => setZoomOpen(false)}
              aria-label="关闭二维码大图"
              className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--fos-text-4)] hover:bg-[var(--fos-fill-mid)] hover:text-[var(--fos-text-1)]"
            >
              <AppIcon name="close" className="h-4 w-4" />
            </button>
          </div>
          <div className="mx-auto inline-flex rounded-[14px] bg-[#ffffff] p-3 shadow-md">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={qr.imageUrl}
              alt={title}
              className="h-[228px] w-[228px] rounded-[6px] object-contain"
              onError={() => setImgFailed(true)}
            />
          </div>
          <p className="mt-3 text-[12px] leading-relaxed text-[var(--fos-text-3)]">{subtitle}</p>
          <p className="mt-1.5 text-[11px] text-[var(--fos-success)]">请使用微信或企业微信扫描上方二维码</p>
        </div>
      </div>
    </ViewportDialogLayer>
  ) : null

  if (variant === 'popover') {
    return (
      <>
        <div
          className="mt-3.5 border-t border-[var(--fos-border-soft)] pt-3"
          data-testid="balance-popover-support-qr"
        >
          <div className="flex items-center gap-3 rounded-[10px] border border-[var(--fos-border-mid)] bg-[var(--fos-bg-2)] p-2.5">
            <button
              type="button"
              onClick={() => setZoomOpen(true)}
              aria-label={`放大查看${title}二维码`}
              className="group relative shrink-0 overflow-hidden rounded-[8px] bg-[#ffffff] p-1 shadow-sm transition-transform hover:scale-[1.03]"
              title="点击放大扫码"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={qr.imageUrl}
                alt={title}
                className="h-[64px] w-[64px] rounded-[4px] object-contain"
                onError={() => setImgFailed(true)}
              />
            </button>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--fos-success)]" />
                <span className="truncate text-[12px] font-semibold text-[var(--fos-text-1)]">{title}</span>
              </div>
              <p className="mt-1 line-clamp-2 text-[11px] leading-[1.45] text-[var(--fos-text-4)]">
                {subtitle}
              </p>
              <button
                type="button"
                onClick={() => setZoomOpen(true)}
                className="mt-1 text-[11px] font-medium text-[var(--fos-primary-text)] hover:underline"
              >
                点击放大扫码 →
              </button>
            </div>
          </div>
        </div>
        {lightbox}
      </>
    )
  }

  if (variant === 'compact') {
    return (
      <>
        <div
          className="mt-3 flex items-center gap-3 rounded-[12px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-1)] p-3"
          data-testid="paywall-support-qr"
        >
          <button
            type="button"
            onClick={() => setZoomOpen(true)}
            aria-label={`放大查看${title}二维码`}
            className="shrink-0 rounded-[8px] bg-[#ffffff] p-1.5 shadow-sm transition-transform hover:scale-[1.03]"
            title="点击放大扫码"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={qr.imageUrl}
              alt={title}
              className="h-[68px] w-[68px] rounded-[4px] object-contain"
              onError={() => setImgFailed(true)}
            />
          </button>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="inline-flex rounded-full border border-[color-mix(in_srgb,var(--fos-success)_30%,transparent)] bg-[var(--fos-success-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--fos-success)]">
                企微群
              </span>
              <span className="truncate text-[13px] font-bold text-[var(--fos-text-1)]">{title}</span>
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-[var(--fos-text-3)]">{subtitle}</p>
            <button
              type="button"
              onClick={() => setZoomOpen(true)}
              className="mt-1 text-[11px] font-medium text-[var(--fos-primary-text)] hover:underline"
            >
              点击放大二维码
            </button>
          </div>
        </div>
        {lightbox}
      </>
    )
  }

  return (
    <>
      <section
        className="rounded-[16px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)] p-5"
        data-testid="billing-support-qr-card"
      >
        <div className="flex flex-col items-start gap-5 sm:flex-row sm:items-center">
          <button
            type="button"
            onClick={() => setZoomOpen(true)}
            aria-label={`放大查看${title}二维码`}
            className="shrink-0 rounded-[12px] bg-[#ffffff] p-2 shadow-sm transition-transform hover:scale-[1.02]"
            title="点击放大扫码"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={qr.imageUrl}
              alt={title}
              className="h-[124px] w-[124px] rounded-[6px] object-contain"
              onError={() => setImgFailed(true)}
            />
          </button>
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full border border-[color-mix(in_srgb,var(--fos-success)_30%,transparent)] bg-[var(--fos-success-soft)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--fos-success)]">
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--fos-success)]" />
                企业微信官方服务群
              </span>
              <h3 className="text-[16px] font-bold text-[var(--fos-text-1)]">{title}</h3>
            </div>
            <p className="text-[13px] leading-relaxed text-[var(--fos-text-2)]">{subtitle}</p>
            <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[11px] text-[var(--fos-text-3)]">
              <span className="rounded-md border border-[var(--fos-border-soft)] bg-[var(--fos-bg-1)] px-2 py-0.5">
                大额充值 / 对公转账
              </span>
              <span className="rounded-md border border-[var(--fos-border-soft)] bg-[var(--fos-bg-1)] px-2 py-0.5">
                企业开票支持
              </span>
              <span className="rounded-md border border-[var(--fos-border-soft)] bg-[var(--fos-bg-1)] px-2 py-0.5">
                问题快速响应
              </span>
              <button
                type="button"
                onClick={() => setZoomOpen(true)}
                className="ml-auto text-[12px] font-medium text-[var(--fos-primary-text)] hover:underline"
              >
                点击放大扫码 →
              </button>
            </div>
          </div>
        </div>
      </section>
      {lightbox}
    </>
  )
}
