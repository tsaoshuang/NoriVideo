import { createContext, useState, useRef, useEffect, useMemo, type CSSProperties } from 'react'
import type { WorkSummary, WorkProject } from './types'
import { projectAspectRatio } from './project-metadata'

export type CoverInfo = { projectId?: string; upload?: string; x: number; y: number; zoom: number; manual: boolean }
export const CoverAction = createContext<((work: WorkSummary, project: WorkProject) => void) | null>(null)
export const defaultCrop: CoverInfo = { x: 50, y: 50, zoom: 1, manual: false }
const palettes = [
  ['#142f48', '#318589', '#f7ddac'],
  ['#512c36', '#ae6956', '#ffd497'],
  ['#1a204a', '#65589e', '#ffa79c'],
  ['#083754', '#477db1', '#d5f5ff'],
  ['#3e253c', '#995375', '#ffdeb0'],
  ['#182739', '#476465', '#c3c7a8'],
]
export function Letter({ name }: { name: string }) {
  const seed = Array.from(name).reduce((n, s) => (n * 31 + s.charCodeAt(0)) >>> 0, 0)
  const [a, b, c] = palettes[seed % palettes.length]
  return (
    <span className="cv-letter" style={{ '--a': a, '--b': b, '--c': c } as CSSProperties}>
      <svg viewBox="0 0 480 270" preserveAspectRatio="none" aria-hidden>
        <circle cx={320 + (seed % 90)} cy={63 + (seed % 30)} r="42" fill={c} />
        <path d={`M0 185 Q105 ${100 + (seed % 65)} 235 176T480 112V270H0Z`} fill={a} opacity=".48" />
        <path d="M0 230 Q170 126 306 205T480 175V270H0Z" fill={a} opacity=".82" />
        <path d="M0 229 Q170 125 306 204T480 174" fill="none" stroke={c} opacity=".45" />
      </svg>
      <span>{name.slice(0, 9)}</span>
    </span>
  )
}
export function Picture({
  src,
  name,
  adjust,
  vertical = false,
}: {
  src?: string | null
  name: string
  adjust?: CoverInfo
  vertical?: boolean
}) {
  const [broken, setBroken] = useState(''),
    [portrait, setPortrait] = useState('')
  if (!src || broken === src) return <Letter name={name} />
  const manual = adjust?.manual
  const fit = !manual && (vertical || portrait === src)
  const position = `${adjust?.x ?? 50}% ${adjust?.y ?? 50}%`
  return (
    <>
      {fit && <img className="ps-blur" loading="lazy" alt="" src={src} />}
      <img
        loading="lazy"
        decoding="async"
        draggable={false}
        alt=""
        src={src}
        onLoad={(e) => {
          const image = e.currentTarget
          if (image.naturalHeight > image.naturalWidth) setPortrait(src)
        }}
        onError={() => setBroken(src)}
        style={{
          position: 'relative',
          objectFit: fit ? 'contain' : 'cover',
          ...(manual
            ? { objectPosition: position, transform: `scale(${adjust.zoom})`, transformOrigin: position }
            : {}),
        }}
      />
    </>
  )
}
export function ShotCover({ shot }: { shot: WorkProject }) {
  return (
    <span className="work-cover cv-shot" aria-hidden="true">
      <Picture src={shot.coverImageUrl} name={shot.name} />
    </span>
  )
}
export function samplePositions(total: number, limit = 8) {
  const count = Math.min(total, limit)
  return Array.from({ length: count }, (_, i) => Math.round((i * (total - 1)) / Math.max(count - 1, 1)))
}

export function CoverTile({ work: w, cover, mini = false }: { work: WorkSummary; cover?: CoverInfo; mini?: boolean }) {
  const [index, setIndex] = useState(-1)
  const timer = useRef<number | undefined>(undefined)
  const pointer = useRef(0)
  const frames = useMemo(() => {
    const ordered = [...w.projects].sort((a,b) => a.createdAt.localeCompare(b.createdAt))
    const visible = ordered.filter(p => p.coverImageUrl)
    const selected = visible.find((p) => p.id === cover?.projectId)
    const main = cover?.upload || selected?.coverImageUrl
    // A custom cover occupies the front slot, without adding a fictitious work.
    const limit = mini ? 1 : Math.max(1, Math.min(8, ordered.length))
    const shots = selected ? visible.filter((p) => p.id !== selected.id) : visible
    const sampled = samplePositions(shots.length, limit - (main ? 1 : 0)).map((i) => {
      const p = shots[i]
      return {
        src: p.coverImageUrl,
        name: p.name,
        vertical: projectAspectRatio(p) === '9:16',
        adjust: undefined as CoverInfo | undefined,
      }
    })
    if (main)
      sampled.unshift({
        src: main,
        name: selected?.name || w.name,
        vertical: !!selected && projectAspectRatio(selected) === '9:16',
        adjust: cover,
      })
    const missing = ordered.filter(p => !p.coverImageUrl)
    const slots = limit - sampled.length
    if (slots > 0) for (const index of samplePositions(missing.length, slots)) {
      const p = missing[index]
      sampled.push({ src: null, name: sampled.length ? p.name || w.name : w.name, vertical: false, adjust: undefined })
    }
    return sampled
  }, [w, cover, mini])
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const hovering = index >= 0 && frames.length > 1
  const selected = hovering ? Math.min(index, frames.length - 1) : 0
  const position = (el: HTMLElement, x: number) => {
    const rect = el.getBoundingClientRect()
    return Math.max(0, Math.min(frames.length - 1, Math.floor(((x - rect.left) * frames.length) / rect.width)))
  }
  const stop = () => {
    window.clearTimeout(timer.current)
    setIndex(-1)
  }
  if (mini)
    return (
      <span className="cv-shot">
        <Picture src={frames[0]?.src} adjust={frames[0]?.adjust} name={w.name} />
      </span>
    )
  return (
    <span
      className={`cv-tile ${frames.length ? 'cv-stack' : 'cv-single'} ${hovering ? 'cv-scrub' : ''}`}
      data-name={w.name}
      onPointerEnter={(e) => {
        if (e.pointerType !== 'mouse' || frames.length < 2 || !matchMedia('(any-hover:hover)').matches) return
        pointer.current = position(e.currentTarget, e.clientX)
        window.clearTimeout(timer.current)
        timer.current = window.setTimeout(() => setIndex(pointer.current), 300)
      }}
      onPointerMove={(e) => {
        if (e.pointerType !== 'mouse') return
        pointer.current = position(e.currentTarget, e.clientX)
        if (hovering) setIndex(pointer.current)
      }}
      onPointerLeave={stop}
      onPointerCancel={stop}
    >
      {frames.length === 0 ? (
        <Letter name={w.name} />
      ) : (
        frames.slice(0, hovering ? 8 : 3).map((frame, i) => (
          <span
            className="cv-frame"
            data-layer={
              i === selected
                ? 'front'
                : i === (selected + 1) % frames.length
                  ? 'middle'
                  : i === (selected + 2) % frames.length
                    ? 'back'
                    : 'preload'
            }
            key={i}
          >
            <Picture src={frame.src} name={frame.name} adjust={frame.adjust} />
          </span>
        ))
      )}
      {frames[selected]?.vertical && <span className="cv-ratio">9:16</span>}
      <span className="ps-count">{hovering ? `${selected + 1} / ${frames.length}` : `${w.projectCount} 个作品`}</span>
      {hovering && (
        <>
          <span className="cv-name">{frames[selected].name}</span>
          <span className="cv-track">
            {frames.map((_, i) => (
              <i key={i} data-on={i === selected} />
            ))}
          </span>
        </>
      )}
    </span>
  )
}
