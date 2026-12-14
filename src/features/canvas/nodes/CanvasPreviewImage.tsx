'use client'

import { memo, useCallback, useEffect, useRef, useState, type ImgHTMLAttributes } from 'react'
import { MediaImage, type MediaImageProps } from '@/components/media/MediaImage'
import { previewLoader } from '../preview-loader'

const NOOP = () => {}

// A card only starts fetching its preview once a loader slot is free, so a burst of mounted cards cannot flood the network.
export function usePreviewSlot(src: string | null | undefined, immediate = false) {
  const [grantedSrc, setGrantedSrc] = useState<string | null>(null)
  const releaseRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    if (immediate || !src) {
      releaseRef.current = null
      setGrantedSrc(null)
      return
    }
    const release = previewLoader.request(() => setGrantedSrc(src))
    releaseRef.current = release
    return () => {
      release()
      if (releaseRef.current === release) releaseRef.current = null
    }
  }, [immediate, src])

  const settle = useCallback(() => releaseRef.current?.(), [])
  if (immediate) return { src: src || null, settle: NOOP }
  return { src: src && grantedSrc === src ? src : null, settle }
}

export const CanvasPreviewImage = memo(function CanvasPreviewImage({
  src,
  priority,
  loading,
  onLoad,
  onError,
  draggable = false,
  ...props
}: MediaImageProps) {
  void loading
  const slot = usePreviewSlot(src, Boolean(priority))
  return (
    <MediaImage
      {...props}
      // Once a previewLoader slot is granted, load eagerly so offscreen cards cannot defer onLoad and wedge the queue.
      priority
      draggable={draggable}
      src={slot.src}
      onLoad={(event) => { slot.settle(); onLoad?.(event) }}
      onError={(event) => { slot.settle(); onError?.(event) }}
    />
  )
})

export const CanvasPosterImage = memo(function CanvasPosterImage({
  src,
  priority,
  loading,
  onLoad,
  onError,
  draggable = false,
  ...props
}: {
  src: string
  priority?: boolean
  onError?: () => void
} & Omit<ImgHTMLAttributes<HTMLImageElement>, 'src' | 'onError'>) {
  void loading
  const slot = usePreviewSlot(src, Boolean(priority))
  if (!slot.src) return null
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      {...props}
      draggable={draggable}
      loading="eager"
      src={slot.src}
      alt={props.alt ?? ''}
      onLoad={(event) => { slot.settle(); onLoad?.(event) }}
      onError={() => { slot.settle(); onError?.() }}
    />
  )
})
