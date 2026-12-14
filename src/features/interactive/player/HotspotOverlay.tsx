'use client'

import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type SyntheticEvent } from 'react'
import { hotspotAt, mediaContainBox, unrotateHotspotPoint } from '@/lib/interactive/hotspot'
import { interactionTimeoutHandle } from '@/lib/interactive/interaction'
import type { StoryInteractionNode } from '@/lib/interactive/types'
import { toDisplayImageUrl } from '@/lib/media/image-url'
import { InteractionCountdown } from './InteractionCountdown'
import type { StageTurn } from './stage-orientation'

export function HotspotOverlay({ node, orientation, startedAt, durationSec = node.durationSec, turn = 0, className = '', onResult }: {
  node: StoryInteractionNode
  orientation: 'portrait' | 'landscape'
  startedAt: number
  durationSec?: number
  turn?: StageTurn
  className?: string
  onResult: (handle: string) => void
}) {
  const layerRef = useRef<HTMLDivElement | null>(null)
  const doneRef = useRef(false)
  const [mediaSize, setMediaSize] = useState({ width: 0, height: 0 })
  const [layerSize, setLayerSize] = useState({ width: 0, height: 0 })

  useEffect(() => {
    const layer = layerRef.current
    if (!layer) return
    const measure = () => {
      const rect = layer.getBoundingClientRect()
      const width = turn === 1 ? rect.height : rect.width
      const height = turn === 1 ? rect.width : rect.height
      setLayerSize((prev) => (prev.width === width && prev.height === height ? prev : { width, height }))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(layer)
    return () => observer.disconnect()
  }, [turn])

  if (node.spec.type !== 'hotspot') return null
  const spec = node.spec
  const frameSrc = toDisplayImageUrl(spec.frameImageUrl)
  // The puzzle frame replaces frozen or standalone stages; over live playback it would hide the video.
  const showFrame = !!frameSrc && node.during !== 'play'
  const onMediaLoad = (event: SyntheticEvent<HTMLImageElement>) => setMediaSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })
  const onDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (doneRef.current) return
    event.preventDefault()
    const layer = layerRef.current
    if (!layer) return
    const rect = layer.getBoundingClientRect()
    const local = unrotateHotspotPoint(event.clientX - rect.left, event.clientY - rect.top, rect.width, rect.height, turn)
    const video = layer.parentElement?.querySelector('video')
    const mediaWidth = showFrame ? mediaSize.width : (video?.videoWidth || rect.width)
    const mediaHeight = showFrame ? mediaSize.height : (video?.videoHeight || rect.height)
    const stageWidth = turn === 1 ? rect.height : rect.width
    const stageHeight = turn === 1 ? rect.width : rect.height
    const handle = hotspotAt(spec.zones, mediaContainBox(stageWidth, stageHeight, mediaWidth, mediaHeight), local.x, local.y)
    if (!handle) return
    doneRef.current = true
    onResult(handle)
  }
  const zoneBox = showFrame && mediaSize.width && mediaSize.height && layerSize.width > 0 && layerSize.height > 0
    ? mediaContainBox(layerSize.width, layerSize.height, mediaSize.width, mediaSize.height)
    : null
  const zoneBoxStyle: CSSProperties | undefined = zoneBox
    ? {
        left: `${(zoneBox.left / layerSize.width) * 100}%`,
        top: `${(zoneBox.top / layerSize.height) * 100}%`,
        width: `${(zoneBox.width / layerSize.width) * 100}%`,
        height: `${(zoneBox.height / layerSize.height) * 100}%`,
      }
    : undefined
  return (
    <div className={`nori-int-overlay is-hotspot is-${orientation} ${className}`} data-testid="interaction-overlay" data-kind="hotspot">
      <InteractionCountdown startedAt={startedAt} durationSec={durationSec} onTimeout={() => { if (!doneRef.current) { doneRef.current = true; onResult(interactionTimeoutHandle(spec)!) } }} />
      <div ref={layerRef} className={`nori-hotspot-layer${spec.showZones ? ' is-visible' : ''}`} data-testid="hotspot-layer" onPointerDown={onDown}>
        {showFrame ? <img className="nori-hotspot-frame" src={frameSrc || undefined} alt="" onLoad={onMediaLoad} draggable={false} /> : null}
        <div className="nori-hotspot-zones" style={zoneBoxStyle}>
          {spec.zones.map((zone) => <span key={zone.id} className="nori-hotspot-zone" style={{ left: `${zone.x * 100}%`, top: `${zone.y * 100}%`, width: `${zone.w * 100}%`, height: `${zone.h * 100}%` } as CSSProperties} aria-label={zone.label} />)}
        </div>
      </div>
    </div>
  )
}
