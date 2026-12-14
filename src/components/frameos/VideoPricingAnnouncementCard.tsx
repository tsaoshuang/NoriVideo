'use client'

import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { useSession } from 'next-auth/react'
import { Link } from '@/i18n/navigation'
import { AppIcon } from '@/components/ui/icons'
import { useDismissableDialog } from '@/components/ui/useDismissableDialog'
import { apiFetch } from '@/lib/api-fetch'
import {
  readVideoPricingDismissedKey,
  writeVideoPricingDismissedKey,
} from '@/lib/frameos/video-pricing-dismissal'
import { AUTHENTICATED_HOME_PATHNAME } from '@/lib/home/default-route'
import type { VideoPricingAnnouncementData } from '@/lib/platform-services/video-pricing-announcement'
import { ViewportDialogLayer } from './ViewportDialogLayer'
import './video-pricing-announcement.css'

const RETRY_DELAYS_MS = [800, 2000] as const
const FOCUS_SYNC_COOLDOWN_MS = 2000

export interface VideoPricingAnnouncementCardProps {
  /** Optional preloaded announcement payload (primarily for tests/SSR). */
  initialData?: VideoPricingAnnouncementData | null
  /** Incrementing counter to explicitly reopen the modal after dismissal. */
  openTrigger?: number
  /** Optional callback fired when the modal is dismissed. */
  onDismiss?: () => void
  /** Reports whether announcement pricing data is available (non-empty models). */
  onAvailabilityChange?: (available: boolean) => void
}

function getDismissVersion(data: VideoPricingAnnouncementData): string {
  return data.updatedAt || 'default'
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  )
}

function formatPricePerSecond(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return '—'
  }
  return `¥${value.toFixed(2)}`
}

interface VideoPricingAnnouncementDialogProps {
  data: VideoPricingAnnouncementData
  onDismiss: () => void
}

function VideoPricingAnnouncementDialog({
  data,
  onDismiss,
}: VideoPricingAnnouncementDialogProps) {
  const dialogRef = useRef<HTMLElement>(null)
  const titleId = useId()
  const { onBackdropMouseDown } = useDismissableDialog({ onClose: onDismiss })
  const hasPerRequestModel = data.models.some((model) => model.billingUnit === 'request')
  const hasPerSecondModel = data.models.some((model) => model.billingUnit !== 'request')
  const modelHeaderUnit = hasPerRequestModel && !hasPerSecondModel ? '元/条' : (data.unit || '元/秒')
  const subtitleText = hasPerRequestModel
    ? (hasPerSecondModel
      ? '支持按秒与按条透明计费，工作流、画布、百宝箱、分镜均可使用。'
      : '按条固定透明计费（与时长无关），工作流、画布、百宝箱、分镜均可使用。')
    : '多款视频模型按秒透明计费，工作流、画布、百宝箱、分镜均可使用。'
  const footnoteText = hasPerRequestModel
    ? (hasPerSecondModel
      ? '按实际生成秒数或按条（标有 /条）计费 · 价格随平台配置实时同步'
      : '按条固定计费（与时长无关）· 价格随平台配置实时同步')
    : '按实际生成秒数计费 · 价格随平台配置实时同步'

  useEffect(() => {
    const dialog = dialogRef.current
    if (dialog && !dialog.contains(document.activeElement)) {
      dialog.focus()
    }
  }, [])

  return (
    <ViewportDialogLayer>
      <div
        className="fos-overlay vpa-overlay"
        role="presentation"
        onMouseDown={onBackdropMouseDown}
      >
        <section
          ref={dialogRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          className="vpa-card vpa-dialog"
          data-testid="home-video-pricing-announcement"
        >
          <div className="vpa-head-bar">
            <div className="vpa-head-copy">
              <div className="vpa-head">
                <AppIcon name="sparkles" className="vpa-title-icon" aria-hidden="true" />
                <h2 id={titleId} className="vpa-title">视频模型特惠上线</h2>
                <span className="vpa-pills">
                  <span className="vpa-pill is-new">NEW</span>
                  <span className="vpa-pill is-promo">限时特惠</span>
                </span>
              </div>

              <p className="vpa-subtitle">
                {subtitleText}
              </p>
            </div>

            <button
              type="button"
              className="vpa-close"
              data-testid="home-video-pricing-close"
              aria-label="关闭视频模型价格公告"
              onClick={onDismiss}
            >
              <AppIcon name="close" />
            </button>
          </div>

          <div className="vpa-table-wrap">
            <table className="vpa-table">
              <thead className="vpa-thead">
                <tr>
                  <th scope="col" className="vpa-th-model">
                    模型 ({modelHeaderUnit})
                  </th>
                  {data.columns.map((column) => (
                    <th key={column} scope="col" className="vpa-th-price">
                      {column.toUpperCase()}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.models.map((model) => (
                  <tr key={model.key} className="vpa-row">
                    <td className="vpa-td-model">
                      <div className="vpa-model-head">
                        <span className="vpa-model-name">{model.displayName}</span>
                        {model.badge ? <span className="vpa-model-badge">{model.badge}</span> : null}
                        {model.isDefault ? <span className="vpa-model-default">默认</span> : null}
                      </div>
                      {model.description ? (
                        <p className="vpa-model-desc" title={model.description}>
                          {model.description}
                        </p>
                      ) : null}
                    </td>
                    {data.columns.map((column) => {
                      const price = model.pricesPerSecond[column]
                      const hasPrice = typeof price === 'number' && Number.isFinite(price) && price > 0
                      const isPerRequest = model.billingUnit === 'request'
                      return (
                        <td key={column} className="vpa-td-price">
                          {hasPrice ? (
                            <span className="vpa-price">
                              {formatPricePerSecond(price)}
                              {isPerRequest ? (
                                <span
                                  className="vpa-price-unit"
                                  style={{ fontSize: '11px', fontWeight: 500, opacity: 0.9, marginLeft: '1px' }}
                                >
                                  /条
                                </span>
                              ) : null}
                            </span>
                          ) : (
                            <span className="vpa-price-empty" aria-label="不支持">
                              —
                            </span>
                          )}
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="vpa-footer">
            <span className="vpa-footnote">{footnoteText}</span>
            <Link
              href={{ pathname: AUTHENTICATED_HOME_PATHNAME }}
              className="vpa-cta"
              data-testid="home-video-pricing-cta"
              onClick={onDismiss}
            >
              立即体验 →
            </Link>
          </div>
        </section>
      </div>
    </ViewportDialogLayer>
  )
}

export function VideoPricingAnnouncementCard({
  initialData,
  openTrigger = 0,
  onDismiss,
  onAvailabilityChange,
}: VideoPricingAnnouncementCardProps = {}) {
  const { data: session, status } = useSession()
  const TEST_MODE = process.env.NEXT_PUBLIC_NORI_TEST_MODE === 'true'
  const userId = session?.user?.id ?? null
  const loginId = session?.user?.loginId ?? null
  const identityKey = `${userId ?? ''}:${loginId ?? ''}`
  const canFetch =
    initialData === undefined &&
    ((status === 'authenticated' && Boolean(userId)) || (TEST_MODE && status !== 'loading'))

  const [data, setData] = useState<VideoPricingAnnouncementData | null>(
    initialData !== undefined ? initialData : null,
  )
  const [isOpen, setIsOpen] = useState(false)
  const lastFetchTriggerRef = useRef(0)
  const lastOpenTriggerRef = useRef(0)
  const openTriggerRef = useRef(openTrigger)
  const requestIdRef = useRef(0)
  const abortControllerRef = useRef<AbortController | null>(null)
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastFetchAtRef = useRef(0)
  const mountedRef = useRef(true)
  const onDismissRef = useRef(onDismiss)
  const onAvailabilityChangeRef = useRef(onAvailabilityChange)

  useEffect(() => {
    openTriggerRef.current = openTrigger
    onDismissRef.current = onDismiss
    onAvailabilityChangeRef.current = onAvailabilityChange
  })

  const cancelPendingFetch = useCallback(() => {
    requestIdRef.current += 1
    if (retryTimerRef.current !== null) {
      clearTimeout(retryTimerRef.current)
      retryTimerRef.current = null
    }
    if (abortControllerRef.current) {
      abortControllerRef.current.abort()
      abortControllerRef.current = null
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      cancelPendingFetch()
    }
  }, [cancelPendingFetch])

  const startFetch = useCallback(() => {
    if (!mountedRef.current || !canFetch) return

    cancelPendingFetch()
    const requestId = requestIdRef.current

    const runAttempt = (attempt: number) => {
      if (!mountedRef.current || requestId !== requestIdRef.current) return

      const controller = new AbortController()
      abortControllerRef.current = controller
      lastFetchAtRef.current = Date.now()

      void apiFetch('/api/frameos/video-pricing-announcement', {
        cache: 'no-store',
        signal: controller.signal,
        headers: { 'x-silent-paywall': '1' },
      })
        .then(async (response) => {
          if (!mountedRef.current || requestId !== requestIdRef.current || controller.signal.aborted) {
            return
          }
          if (!response.ok) {
            throw new Error(`HTTP ${response.status}`)
          }
          const payload = (await response.json()) as VideoPricingAnnouncementData & { success?: boolean }
          if (!mountedRef.current || requestId !== requestIdRef.current || controller.signal.aborted) {
            return
          }
          if (abortControllerRef.current === controller) {
            abortControllerRef.current = null
          }
          if (!payload || !Array.isArray(payload.models) || !Array.isArray(payload.columns)) {
            setData(null)
            return
          }
          setData({
            unit: payload.unit || '元/秒',
            columns: payload.columns,
            models: payload.models,
            isTeamMapped: Boolean(payload.isTeamMapped),
            updatedAt: payload.updatedAt ?? null,
          })
        })
        .catch((error: unknown) => {
          if (!mountedRef.current || requestId !== requestIdRef.current || controller.signal.aborted) {
            return
          }
          if (isAbortError(error)) {
            return
          }
          if (abortControllerRef.current === controller) {
            abortControllerRef.current = null
          }
          const retryDelay = RETRY_DELAYS_MS[attempt]
          if (typeof retryDelay === 'number') {
            retryTimerRef.current = setTimeout(() => {
              retryTimerRef.current = null
              runAttempt(attempt + 1)
            }, retryDelay)
          }
        })
    }

    runAttempt(0)
  }, [canFetch, cancelPendingFetch])

  useEffect(() => {
    if (initialData !== undefined) {
      cancelPendingFetch()
      setData(initialData)
      return
    }

    cancelPendingFetch()
    setData(null)
    setIsOpen(false)

    if (!canFetch) {
      lastFetchAtRef.current = 0
      return
    }

    lastFetchTriggerRef.current = openTriggerRef.current
    startFetch()

    return () => {
      cancelPendingFetch()
    }
  }, [initialData, canFetch, identityKey, cancelPendingFetch, startFetch])

  useEffect(() => {
    if (initialData !== undefined || !canFetch) return

    const syncOnReturn = () => {
      if (document.visibilityState === 'hidden') return
      if (Date.now() - lastFetchAtRef.current < FOCUS_SYNC_COOLDOWN_MS) return
      startFetch()
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return
      syncOnReturn()
    }

    window.addEventListener('focus', syncOnReturn)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      window.removeEventListener('focus', syncOnReturn)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [initialData, canFetch, startFetch])

  const loginKey = loginId || userId || 'anonymous'
  const hasModels = Boolean(data && data.models.length > 0)
  const dismissVersion = data && data.models.length > 0 ? getDismissVersion(data) : null
  const dismissKey = dismissVersion ? `${loginKey}:${dismissVersion}` : null
  const isAccessLocked =
    status === 'authenticated' &&
    session?.user?.accountLayer === 'personal_user' &&
    session?.user?.accessUnlocked === false

  useEffect(() => {
    onAvailabilityChangeRef.current?.(hasModels)
  }, [hasModels])

  useEffect(() => {
    if (!dismissKey || isAccessLocked) {
      setIsOpen(false)
      return
    }
    setIsOpen(readVideoPricingDismissedKey() !== dismissKey)
  }, [dismissKey, isAccessLocked])

  useEffect(() => {
    if (openTrigger <= 0) return

    if (isAccessLocked) {
      lastFetchTriggerRef.current = openTrigger
      lastOpenTriggerRef.current = openTrigger
      return
    }

    if (initialData === undefined && canFetch && openTrigger !== lastFetchTriggerRef.current) {
      lastFetchTriggerRef.current = openTrigger
      startFetch()
    }

    if (hasModels && openTrigger !== lastOpenTriggerRef.current) {
      lastOpenTriggerRef.current = openTrigger
      setIsOpen(true)
    }
  }, [openTrigger, isAccessLocked, initialData, canFetch, startFetch, hasModels])

  const dismiss = useCallback(() => {
    if (dismissKey) {
      writeVideoPricingDismissedKey(dismissKey)
    }
    setIsOpen(false)
    onDismissRef.current?.()
  }, [dismissKey])

  if (!isOpen || !data || data.models.length === 0) {
    return null
  }

  return <VideoPricingAnnouncementDialog data={data} onDismiss={dismiss} />
}
