'use client'
/* eslint-disable @next/next/no-img-element */

import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowRight, Check, Loader2, RefreshCw, ShieldCheck, X } from '@/components/ui/icons'

interface CaptchaChallenge {
  challengeId: string
  bgImage: string
  pieceImage: string
  targetY: number
  width: number
  height: number
  pieceSize: number
  expiresInSec: number
}

type CaptchaStatus = 'loading' | 'idle' | 'dragging' | 'verifying' | 'success' | 'error'

export interface SliderCaptchaModalProps {
  open: boolean
  purpose: 'login' | 'register'
  english?: boolean
  onClose: () => void
  onSuccess: (passTicket: string) => void
}

const LOGICAL_WIDTH = 320
const LOGICAL_HEIGHT = 160
const DEFAULT_PIECE_SIZE = 56
const MAX_TRAIL_POINTS = 120
const SAMPLE_INTERVAL_MS = 16

export function SliderCaptchaModal({
  open,
  purpose,
  english = false,
  onClose,
  onSuccess,
}: SliderCaptchaModalProps) {
  const [challenge, setChallenge] = useState<CaptchaChallenge | null>(null)
  const [status, setStatus] = useState<CaptchaStatus>('loading')
  const [message, setMessage] = useState('')
  const [offsetX, setOffsetX] = useState(0)
  const [shakeKey, setShakeKey] = useState(0)

  const stageRef = useRef<HTMLDivElement>(null)
  const draggingRef = useRef(false)
  const pointerIdRef = useRef<number | null>(null)
  const startClientXRef = useRef(0)
  const startClientYRef = useRef(0)
  const startTimeRef = useRef(0)
  const lastSampleTimeRef = useRef(0)
  const scaleRef = useRef(1)
  const latestLogicalXRef = useRef(0)
  const trailRef = useRef<Array<[number, number, number]>>([])
  const refreshTimerRef = useRef<number | null>(null)
  const successTimerRef = useRef<number | null>(null)
  const requestSeqRef = useRef(0)

  const clearTimers = useCallback(() => {
    if (refreshTimerRef.current !== null) {
      window.clearTimeout(refreshTimerRef.current)
      refreshTimerRef.current = null
    }
    if (successTimerRef.current !== null) {
      window.clearTimeout(successTimerRef.current)
      successTimerRef.current = null
    }
  }, [])

  const fetchChallenge = useCallback(async () => {
    clearTimers()
    const seq = ++requestSeqRef.current
    draggingRef.current = false
    pointerIdRef.current = null
    setStatus('loading')
    setOffsetX(0)
    latestLogicalXRef.current = 0
    setMessage('')
    try {
      const response = await fetch('/api/auth/captcha/challenge', {
        method: 'GET',
        cache: 'no-store',
      })
      const payload = (await response.json().catch(() => ({}))) as Partial<CaptchaChallenge> & {
        error?: { message?: string }
        message?: string
      }
      if (seq !== requestSeqRef.current) return
      if (!response.ok || !payload.challengeId || !payload.bgImage || !payload.pieceImage) {
        throw new Error(
          payload.error?.message || payload.message || (english ? 'Failed to load puzzle.' : '加载验证拼图失败，请点击刷新重试。'),
        )
      }
      setChallenge({
        challengeId: payload.challengeId,
        bgImage: payload.bgImage,
        pieceImage: payload.pieceImage,
        targetY: Number(payload.targetY) || 32,
        width: Number(payload.width) || LOGICAL_WIDTH,
        height: Number(payload.height) || LOGICAL_HEIGHT,
        pieceSize: Number(payload.pieceSize) || DEFAULT_PIECE_SIZE,
        expiresInSec: Number(payload.expiresInSec) || 120,
      })
      setStatus('idle')
    } catch (err) {
      if (seq !== requestSeqRef.current) return
      setStatus('error')
      setMessage(err instanceof Error ? err.message : (english ? 'Failed to load puzzle.' : '加载验证拼图失败，请刷新重试。'))
    }
  }, [clearTimers, english])

  useEffect(() => {
    if (!open) {
      clearTimers()
      draggingRef.current = false
      return
    }
    void fetchChallenge()
    return () => clearTimers()
  }, [open, fetchChallenge, clearTimers])

  useEffect(() => {
    if (!open) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && status !== 'verifying' && status !== 'success') {
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [open, status, onClose])

  const submitVerification = useCallback(async (finalX: number) => {
    if (!challenge) return
    const durationMs = Math.max(0, Math.round(performance.now() - startTimeRef.current))
    const trail = trailRef.current.slice(0, MAX_TRAIL_POINTS)
    setStatus('verifying')
    setMessage('')

    try {
      const response = await fetch('/api/auth/captcha/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          challengeId: challenge.challengeId,
          x: Math.round(finalX * 10) / 10,
          durationMs,
          trail,
          purpose,
        }),
      })
      const payload = (await response.json().catch(() => ({}))) as {
        passTicket?: string
        error?: { message?: string }
        message?: string
      }
      if (!response.ok || !payload.passTicket) {
        throw new Error(
          payload.error?.message || payload.message || (english ? 'Not aligned, please try again.' : '未对齐，请再试一次'),
        )
      }
      setStatus('success')
      setMessage(english ? 'Verified' : '验证通过')
      const ticket = payload.passTicket
      successTimerRef.current = window.setTimeout(() => {
        onSuccess(ticket)
      }, 250)
    } catch (err) {
      setStatus('error')
      setShakeKey((prev) => prev + 1)
      setMessage(err instanceof Error ? err.message : (english ? 'Not aligned, please try again.' : '未对齐，请再试一次'))
      refreshTimerRef.current = window.setTimeout(() => {
        setOffsetX(0)
        latestLogicalXRef.current = 0
        void fetchChallenge()
      }, 650)
    }
  }, [challenge, english, fetchChallenge, onSuccess, purpose])

  useEffect(() => {
    if (!open) return

    const handlePointerMove = (event: PointerEvent) => {
      if (!draggingRef.current) return
      if (pointerIdRef.current !== null && event.pointerId !== pointerIdRef.current) return
      const width = challenge?.width || LOGICAL_WIDTH
      const pieceSize = challenge?.pieceSize || DEFAULT_PIECE_SIZE
      const maxX = Math.max(0, width - pieceSize)
      const scale = scaleRef.current || 1
      const rawLogicalX = (event.clientX - startClientXRef.current) / scale
      const clampedX = Math.max(0, Math.min(maxX, rawLogicalX))
      latestLogicalXRef.current = clampedX
      setOffsetX(clampedX)

      const now = performance.now()
      if (
        now - lastSampleTimeRef.current >= SAMPLE_INTERVAL_MS
        && trailRef.current.length < MAX_TRAIL_POINTS - 1
      ) {
        lastSampleTimeRef.current = now
        const dy = Math.round(((event.clientY - startClientYRef.current) / scale) * 10) / 10
        const dt = Math.round(now - startTimeRef.current)
        trailRef.current.push([Math.round(clampedX * 10) / 10, dy, dt])
      }
    }

    const finishDrag = (event: PointerEvent) => {
      if (!draggingRef.current) return
      if (pointerIdRef.current !== null && event.pointerId !== pointerIdRef.current) return
      draggingRef.current = false
      pointerIdRef.current = null

      const scale = scaleRef.current || 1
      const finalX = latestLogicalXRef.current
      const dy = Math.round(((event.clientY - startClientYRef.current) / scale) * 10) / 10
      const dt = Math.round(performance.now() - startTimeRef.current)
      trailRef.current.push([Math.round(finalX * 10) / 10, dy, dt])

      if (finalX < 8) {
        setOffsetX(0)
        latestLogicalXRef.current = 0
        setStatus('idle')
        return
      }
      void submitVerification(finalX)
    }

    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', finishDrag)
    window.addEventListener('pointercancel', finishDrag)
    return () => {
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', finishDrag)
      window.removeEventListener('pointercancel', finishDrag)
    }
  }, [open, challenge, submitVerification])

  if (!open) return null

  const logicalWidth = challenge?.width || LOGICAL_WIDTH
  const logicalHeight = challenge?.height || LOGICAL_HEIGHT
  const pieceSize = challenge?.pieceSize || DEFAULT_PIECE_SIZE
  const leftPercent = (offsetX / logicalWidth) * 100
  const topPercent = ((challenge?.targetY ?? 32) / logicalHeight) * 100
  const pieceWidthPercent = (pieceSize / logicalWidth) * 100
  const pieceHeightPercent = (pieceSize / logicalHeight) * 100
  const fillPercent = Math.min(100, leftPercent + pieceWidthPercent * 0.5)

  const handleThumbPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!challenge || status !== 'idle') return
    event.preventDefault()
    const stageRect = stageRef.current?.getBoundingClientRect()
    scaleRef.current = stageRect && stageRect.width > 0 ? stageRect.width / logicalWidth : 1
    draggingRef.current = true
    pointerIdRef.current = event.pointerId
    startClientXRef.current = event.clientX
    startClientYRef.current = event.clientY
    const now = performance.now()
    startTimeRef.current = now
    lastSampleTimeRef.current = now
    latestLogicalXRef.current = 0
    trailRef.current = [[0, 0, 0]]
    setOffsetX(0)
    setStatus('dragging')
    setMessage('')
  }

  const trackStateClasses =
    status === 'success'
      ? 'border-emerald-400/50 bg-emerald-500/15'
      : status === 'error'
        ? 'border-rose-400/55 bg-rose-500/15'
        : status === 'dragging'
          ? 'border-[#6e7bff]/60 bg-[#6e7bff]/10'
          : 'border-white/15 bg-white/[0.04]'

  const thumbStateClasses =
    status === 'success'
      ? 'border-emerald-300 bg-emerald-500 text-white shadow-[0_0_16px_rgba(16,185,129,0.5)]'
      : status === 'error'
        ? 'border-rose-300 bg-rose-500 text-white shadow-[0_0_16px_rgba(244,63,94,0.45)]'
        : status === 'dragging'
          ? 'border-[#9aa4ff] bg-[#6e7bff] text-white shadow-[0_0_16px_rgba(110,123,255,0.55)]'
          : 'border-white/25 bg-[#23263a] text-white hover:border-[#6e7bff]/70 hover:bg-[#2b2f48]'

  return (
    <div
      className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={english ? 'Security verification' : '安全验证'}
      data-testid="slider-captcha-modal"
      onClick={(event) => {
        if (event.target === event.currentTarget && status !== 'verifying' && status !== 'success') {
          onClose()
        }
      }}
    >
      <div
        key={shakeKey}
        className={`w-full max-w-[360px] rounded-[16px] border border-white/15 bg-[#14141b]/95 p-4 text-white shadow-[0_24px_60px_rgba(0,0,0,0.65)] ${
          status === 'error' ? 'animate-[noriCaptchaShake_0.34s_ease-in-out]' : ''
        }`}
        onClick={(event) => event.stopPropagation()}
      >
        <style>{`@keyframes noriCaptchaShake { 0%, 100% { transform: translateX(0); } 20% { transform: translateX(-6px); } 40% { transform: translateX(6px); } 60% { transform: translateX(-4px); } 80% { transform: translateX(4px); } }`}</style>

        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck size={16} className="text-[#8e99ff]" aria-hidden="true" />
            <span className="text-[13px] font-semibold text-white/95">
              {english ? 'Slide to complete puzzle' : '请完成安全拼图验证'}
            </span>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => void fetchChallenge()}
              disabled={status === 'loading' || status === 'verifying' || status === 'success'}
              title={english ? 'Refresh puzzle' : '换一张'}
              aria-label={english ? 'Refresh puzzle' : '换一张'}
              className="inline-flex h-7 items-center gap-1 rounded-[7px] px-2 text-[11px] text-white/65 transition-colors hover:bg-white/10 hover:text-white disabled:opacity-40"
            >
              <RefreshCw size={12} className={status === 'loading' ? 'animate-spin' : ''} aria-hidden="true" />
              <span>{english ? 'Refresh' : '换一张'}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              disabled={status === 'verifying' || status === 'success'}
              aria-label={english ? 'Close verification' : '关闭验证弹窗'}
              className="inline-flex h-7 w-7 items-center justify-center rounded-[7px] text-white/55 transition-colors hover:bg-white/10 hover:text-white disabled:opacity-40"
            >
              <X size={15} aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Puzzle Stage (responsive 2:1 matching 320x160 logical coordinates) */}
        <div
          ref={stageRef}
          className="relative mx-auto aspect-[2/1] w-full max-w-[320px] select-none overflow-hidden rounded-[10px] border border-white/10 bg-[#0d1020]"
        >
          {status === 'loading' || !challenge ? (
            <div className="flex h-full w-full items-center justify-center gap-2 text-[12px] text-white/50">
              <Loader2 size={16} className="animate-spin" aria-hidden="true" />
              <span>{english ? 'Loading puzzle…' : '正在加载拼图…'}</span>
            </div>
          ) : (
            <>
              <img
                src={challenge.bgImage}
                alt={english ? 'Captcha puzzle background' : '拼图验证背景'}
                draggable={false}
                className="pointer-events-none block h-full w-full select-none object-cover"
              />
              <img
                src={challenge.pieceImage}
                alt={english ? 'Captcha puzzle piece' : '拼图滑块'}
                draggable={false}
                className="pointer-events-none absolute select-none drop-shadow-[0_4px_10px_rgba(0,0,0,0.65)]"
                style={{
                  left: `${leftPercent}%`,
                  top: `${topPercent}%`,
                  width: `${pieceWidthPercent}%`,
                  height: `${pieceHeightPercent}%`,
                }}
              />
            </>
          )}

          {status === 'success' ? (
            <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-center gap-1.5 bg-emerald-500/85 py-1 text-[12px] font-medium text-white backdrop-blur-xs">
              <Check size={14} aria-hidden="true" />
              <span>{english ? 'Verified' : '验证通过'}</span>
            </div>
          ) : status === 'error' && message ? (
            <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-center bg-rose-500/85 px-2 py-1 text-center text-[11px] font-medium text-white backdrop-blur-xs">
              {message}
            </div>
          ) : null}
        </div>

        {/* Slider Track */}
        <div
          className={`relative mx-auto mt-3.5 h-[42px] w-full max-w-[320px] select-none overflow-hidden rounded-[10px] border transition-colors ${trackStateClasses}`}
          style={{ touchAction: 'none' }}
        >
          <div
            className={`pointer-events-none absolute inset-y-0 left-0 transition-colors ${
              status === 'success'
                ? 'bg-emerald-500/25'
                : status === 'error'
                  ? 'bg-rose-500/25'
                  : 'bg-[#6e7bff]/22'
            }`}
            style={{ width: `${fillPercent}%` }}
          />
          <div className="pointer-events-none flex h-full w-full items-center justify-center text-[12px] text-white/55">
            {status === 'verifying'
              ? (english ? 'Verifying…' : '正在校验…')
              : status === 'success'
                ? (english ? 'Verified' : '验证通过')
                : status === 'dragging'
                  ? ''
                  : (english ? 'Drag slider to fit puzzle' : '向右拖动滑块填充拼图')}
          </div>
          <div
            role="slider"
            tabIndex={0}
            aria-label={english ? 'Puzzle slider handle' : '向右拖动滑块'}
            aria-valuemin={0}
            aria-valuemax={logicalWidth - pieceSize}
            aria-valuenow={Math.round(offsetX)}
            onPointerDown={handleThumbPointerDown}
            style={{
              left: `${leftPercent}%`,
              width: `${pieceWidthPercent}%`,
              touchAction: 'none',
            }}
            className={`absolute inset-y-0 flex cursor-grab items-center justify-center rounded-[9px] border transition-colors active:cursor-grabbing ${thumbStateClasses}`}
          >
            {status === 'verifying' ? (
              <Loader2 size={16} className="animate-spin" aria-hidden="true" />
            ) : status === 'success' ? (
              <Check size={17} aria-hidden="true" />
            ) : (
              <ArrowRight size={17} aria-hidden="true" />
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
