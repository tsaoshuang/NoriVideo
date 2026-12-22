'use client'

import { useEffect, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { useLocale } from 'next-intl'
import { ArrowUpRight, Clapperboard, Layers3, PenLine, Sparkles } from '@/components/ui/icons'
import { Link } from '@/i18n/navigation'
import { NoriThemeToggle } from '@/components/theme/NoriThemeToggle'
import { AuthHelpButton } from './auth/AuthHelpButton'
import { AuthCreativeScene } from './auth/AuthCreativeScene'
import { NoriBrandMark } from '@/components/brand/NoriBrandMark'

type CSSVars = CSSProperties & Record<'--i' | '--frame-hue', string | number>

/** Split a headline into kinetic tokens: one glyph per CJK character, one word per Latin word. */
function kineticTokens(text: string): string[] {
  if (/\s/.test(text)) return text.split(/(\s+)/).filter((token) => token.length > 0)
  return Array.from(text)
}

function KineticText({ text, offset = 0 }: { text: string; offset?: number }) {
  return (
    <>
      {kineticTokens(text).map((token, index) => (
        /^\s+$/.test(token)
          ? <span key={`space-${index}`} className="nori-auth-token-space" aria-hidden="true"> </span>
          : (
            <span
              key={`${token}-${index}`}
              className="nori-auth-token"
              style={{ '--i': index + offset } as CSSVars}
            >
              {token}
            </span>
          )
      ))}
    </>
  )
}

function SceneTimecode() {
  const [timecode, setTimecode] = useState('00:00:00:00')
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const started = performance.now()
    const pad = (value: number) => String(value).padStart(2, '0')
    const update = () => {
      const total = (performance.now() - started) / 1000
      const whole = Math.floor(total)
      const frames = Math.floor((total - whole) * 24)
      setTimecode(`${pad(Math.floor(whole / 3600))}:${pad(Math.floor((whole % 3600) / 60))}:${pad(whole % 60)}:${pad(frames)}`)
    }
    update()
    const timer = window.setInterval(update, 83)
    return () => window.clearInterval(timer)
  }, [])
  return <span className="nori-auth-slate-time">{timecode}</span>
}

const REEL_HUES = [
  'var(--fos-hue-canvas)',
  'var(--fos-hue-project)',
  'var(--fos-hue-asset)',
  'var(--fos-hue-tool)',
  'var(--fos-brand-solid)',
  'var(--fos-hue-video)',
  'var(--fos-info)',
  'var(--fos-success)',
]

const REEL_LABELS: Record<'zh' | 'en', string[]> = {
  zh: ['灵感', '故事', '角色', '场景', '分镜', '镜头', '配音', '成片'],
  en: ['Idea', 'Story', 'Cast', 'World', 'Board', 'Shot', 'Voice', 'Final'],
}

export function FosAuthShell({
  title,
  subtitle,
  children,
  footer,
}: {
  title: string
  subtitle: string
  children: ReactNode
  footer: ReactNode
}) {
  const english = useLocale() === 'en'
  const rootRef = useRef<HTMLElement>(null)
  const workflow = english
    ? [{ icon: PenLine, title: 'Story', detail: 'An idea takes shape' }, { icon: Layers3, title: 'World', detail: 'Make it your own' }, { icon: Clapperboard, title: 'Film', detail: 'Bring it to life' }]
    : [{ icon: PenLine, title: '故事构建', detail: '让灵感落笔' }, { icon: Layers3, title: '资产创作', detail: '让世界成形' }, { icon: Clapperboard, title: '镜头叙事', detail: '让故事发生' }]
  const reel = REEL_LABELS[english ? 'en' : 'zh']

  // Pointer parallax is purely decorative: CSS consumes --auth-px/--auth-py and
  // the whole effect is skipped for reduced-motion users.
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
    let frame = 0
    let nextX = 0
    let nextY = 0
    const apply = () => {
      frame = 0
      root.style.setProperty('--auth-px', nextX.toFixed(3))
      root.style.setProperty('--auth-py', nextY.toFixed(3))
    }
    const onPointerMove = (event: PointerEvent) => {
      if (reduced.matches) return
      nextX = (event.clientX / Math.max(1, window.innerWidth) - 0.5) * 2
      nextY = (event.clientY / Math.max(1, window.innerHeight) - 0.5) * 2
      if (!frame) frame = window.requestAnimationFrame(apply)
    }
    window.addEventListener('pointermove', onPointerMove, { passive: true })
    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      if (frame) window.cancelAnimationFrame(frame)
    }
  }, [])

  return (
    <main className="nori-auth" ref={rootRef}>
      <div className="nori-auth-ambient" aria-hidden="true" />
      <AuthCreativeScene />
      <div className="nori-auth-frame" aria-hidden="true" />
      <header className="nori-auth-header">
        <Link href={{ pathname: '/' }} className="nori-auth-brand" aria-label="LanmiaoTV">
          <NoriBrandMark size={38} className="nori-auth-brand-cat" />
          <span className="lanmiao-wordmark" aria-hidden="true" />
        </Link>
        <span className="nori-auth-header-label">{english ? 'A SPACE FOR YOUR NEXT STORY' : '为每一个好故事而生'}</span>
        <div className="nori-auth-header-actions">
          <NoriThemeToggle />
          <AuthHelpButton label={english ? 'Getting started' : '使用指南'} />
          <a href="#workspace-signin" className="nori-auth-header-enter" onClick={(event) => {
            event.preventDefault()
            document.getElementById('workspace-signin')?.scrollIntoView({
              block: 'center',
              behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
            })
            const focusTarget =
              document.getElementById('username')
              || document.getElementById('signin-phone')
              || document.getElementById('personal-phone')
            focusTarget?.focus({ preventScroll: true })
          }}>{english ? 'Your workspace' : '进入工作台'}<ArrowUpRight size={15} aria-hidden="true" /></a>
        </div>
      </header>

      <div className="nori-auth-layout">
        <section className="nori-auth-story" aria-labelledby="nori-auth-story-title">
          <div className="nori-auth-story-top">
            <p className="nori-auth-eyebrow">
              <span className="nori-auth-rec" aria-hidden="true" />
              <span>THE NEXT SCENE IS YOURS</span>
              <span className="nori-auth-eyebrow-line" />
            </p>
            <div className="nori-auth-slate" aria-hidden="true">
              <span className="nori-auth-slate-cell">SCENE 01</span>
              <span className="nori-auth-slate-cell">TAKE 01</span>
              <span className="nori-auth-slate-cell nori-auth-slate-cell-time"><SceneTimecode /></span>
              <span className="nori-auth-slate-cell nori-auth-slate-cell-fps">24 FPS</span>
            </div>
          </div>

          <h1 id="nori-auth-story-title" className="fos-display">
            <span className="nori-auth-headline-line">
              <KineticText text={english ? 'Every story.' : '让想象，'} offset={0} />
            </span>
            <span className="nori-auth-headline-line is-accent">
              <KineticText text={english ? 'A world of possibilities.' : '成为下一幕。'} offset={english ? 5 : 5} />
              <svg className="nori-auth-stroke" viewBox="0 0 340 20" preserveAspectRatio="none" aria-hidden="true">
                <path d="M3 14 C 84 3, 196 18, 337 7" />
              </svg>
            </span>
          </h1>
          <p className="nori-auth-story-description">{english
            ? 'From the first spark to the final frame. One workspace for your story, your team, and everything in between.'
            : '从第一行灵感，到最后一帧画面。把故事、资产与镜头，连接成你的下一部作品。'}</p>

          <div className="nori-auth-reel" aria-hidden="true">
            <div className="nori-auth-reel-track">
              {[0, 1].map((copy) => (
                <div className="nori-auth-reel-half" key={copy}>
                  {reel.map((label, index) => (
                    <span
                      className="nori-auth-reel-frame"
                      key={`${copy}-${label}`}
                      style={{ '--frame-hue': REEL_HUES[index % REEL_HUES.length] } as CSSVars}
                    >
                      <i>{String((index + 1) % 100).padStart(2, '0')}</i>
                      <b>{label}</b>
                    </span>
                  ))}
                </div>
              ))}
            </div>
          </div>

          <div className="nori-auth-workflow" aria-label={english ? 'Creative workflow' : '创作流程'}>
            {workflow.map(({ icon: Icon, title: itemTitle, detail }, index) => (
              <div className="nori-auth-workflow-item" key={itemTitle} style={{ '--i': index } as CSSVars}>
                <span className="nori-auth-workflow-icon"><Icon size={16} strokeWidth={1.5} aria-hidden="true" /></span>
                <div><strong>{itemTitle}</strong><span>{detail}</span></div>
                {index < workflow.length - 1 ? <span className="nori-auth-workflow-connector" aria-hidden="true">→</span> : null}
              </div>
            ))}
          </div>
        </section>

        <section id="workspace-signin" tabIndex={-1} className="nori-auth-access" aria-labelledby="nori-auth-access-title">
          <div className="nori-auth-card">
            <div className="nori-auth-card-kicker"><span aria-hidden="true" /><span>YOUR CREATIVE WORKSPACE</span></div>
            <h2 id="nori-auth-access-title">{title}</h2>
            <p className="nori-auth-card-description">{subtitle}</p>
            <div className="nori-auth-card-content">{children}</div>
            <div className="nori-auth-card-footer">{footer}</div>
          </div>
          <p className="nori-auth-access-note"><span aria-hidden="true" /><span>{english ? 'Your stories. Your team. Your own space.' : '独立工作区，让创作与协作井然有序。'}</span></p>
        </section>
      </div>

      <footer className="nori-auth-footer">
        <span>© {new Date().getFullYear()} LanmiaoTV</span>
        <span className="nori-auth-footer-center">{english ? 'MADE FOR STORIES. BUILT FOR CREATORS.' : '故事，由你定义。'}</span>
        <span>IMAGINE. CREATE. TOGETHER.</span>
      </footer>
    </main>
  )
}
