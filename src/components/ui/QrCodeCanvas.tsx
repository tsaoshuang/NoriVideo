'use client'

import { useEffect, useRef, useState } from 'react'
import { renderQrToCanvas } from '@/lib/qr/encode-qr'

export function QrCodeCanvas({
  value,
  size = 200,
  className = '',
}: {
  value: string
  size?: number
  className?: string
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const [encodeFailed, setEncodeFailed] = useState(false)

  useEffect(() => {
    if (!canvasRef.current || !value) return
    try {
      setEncodeFailed(false)
      renderQrToCanvas(canvasRef.current, value, size)
    } catch {
      setEncodeFailed(true)
    }
  }, [value, size])

  if (encodeFailed) {
    return (
      <div
        style={{ width: size, height: size }}
        className={`flex items-center justify-center rounded-[10px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)] p-4 text-center text-[12px] text-[var(--fos-text-3)] ${className}`.trim()}
      >
        二维码生成失败，请重新发起支付
      </div>
    )
  }

  return (
    <canvas
      ref={canvasRef}
      width={size}
      height={size}
      style={{ width: size, height: size }}
      aria-label="收款二维码"
      className={`rounded-[10px] bg-white ${className}`.trim()}
    />
  )
}
