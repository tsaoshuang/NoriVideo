'use client'

import type { ReactNode } from 'react'
import { useLocale } from 'next-intl'
import { Link } from '@/i18n/navigation'
import { NoriThemeToggle } from '@/components/theme/NoriThemeToggle'
import { AuthHelpButton } from './auth/AuthHelpButton'
import { AuthCreativeScene } from './auth/AuthCreativeScene'
import { NoriBrandMark } from '@/components/brand/NoriBrandMark'

/**
 * 「开场 · Opening Leader」 — the public auth stage.
 * A cinema-dark screening panel on the left (the animated film-leader scene),
 * a quiet solid sign-in panel on the right. No gradients, no glass, no ornaments.
 */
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

  return (
    <main className="nori-auth">
      <div className="nori-auth-ambient" aria-hidden="true" />
      <header className="nori-auth-header">
        <Link href={{ pathname: '/' }} className="nori-auth-brand" aria-label="LanmiaoTV">
          <NoriBrandMark size={34} className="nori-auth-brand-cat" />
          <span className="lanmiao-wordmark" aria-hidden="true" />
        </Link>
        <div className="nori-auth-header-actions">
          <NoriThemeToggle />
          <AuthHelpButton label={english ? 'Getting started' : '使用指南'} />
        </div>
      </header>

      <div className="nori-auth-stage">
        <section className="nori-auth-screen" aria-labelledby="nori-auth-story-title">
          <AuthCreativeScene />
          <span className="nori-auth-screen-mark" aria-hidden="true">REEL 01 · 24 FPS</span>
          <div className="nori-auth-caption">
            <p className="nori-auth-caption-eyebrow">
              <span className="nori-auth-caption-dot" aria-hidden="true" />
              <span>{english ? 'NOW SHOWING' : '正在放映'}</span>
            </p>
            <h1 id="nori-auth-story-title" className="fos-display">
              {english ? 'Your next scene starts here.' : '下一幕，由你开场。'}
            </h1>
            <p className="nori-auth-caption-sub">
              {english
                ? 'From the first spark to the final frame — one workspace for your story, your world and every shot in between.'
                : '从第一行灵感，到最后一帧画面。把故事、资产与镜头，连成你的下一部作品。'}
            </p>
          </div>
        </section>

        <section id="workspace-signin" tabIndex={-1} className="nori-auth-access" aria-labelledby="nori-auth-access-title">
          <div className="nori-auth-card">
            <h2 id="nori-auth-access-title">{title}</h2>
            <p className="nori-auth-card-description">{subtitle}</p>
            <div className="nori-auth-card-content">{children}</div>
            {footer ? <div className="nori-auth-card-footer">{footer}</div> : null}
          </div>
        </section>
      </div>

      <footer className="nori-auth-footer">
        <span>© {new Date().getFullYear()} LanmiaoTV</span>
        <span>{english ? 'Made for every good story.' : '为每一个好故事而生'}</span>
      </footer>
    </main>
  )
}
