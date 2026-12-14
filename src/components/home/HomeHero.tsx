'use client'

import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Sparkles } from '@/components/ui/icons'
import { Link } from '@/i18n/navigation'
import type { HomeCopy } from './home-copy'
import { HomeHeadline } from './HomeHeadline'
import { HomeTv } from './HomeTv'
import type { HomeEnter } from './useHomeMotion'
import { usePointerTilt } from './useHomeMotion'

function ArrowDown() {
  return <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M8 3v10M3.5 8.5 8 13l4.5-4.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
}

function Marquee({ reverse = false }: { reverse?: boolean }) {
  return <div className={`lm-marquee${reverse ? ' lm-marquee-reverse' : ''}`} aria-hidden="true"><div><span>LANMIAO TV ✦ JUMP CUT ✦ ACTION ✦ 喵 ✦ </span><span>LANMIAO TV ✦ JUMP CUT ✦ ACTION ✦ 喵 ✦ </span></div></div>
}

interface HomeReferralBanner {
  code: string
  referrerLabel: string
  discountBps: number
  referralExtraPoints: number
}

function formatDiscountLabel(discountBps: number): string | null {
  if (!Number.isFinite(discountBps) || discountBps <= 0 || discountBps >= 10000) return null
  const fold = (10000 - discountBps) / 1000
  const formatted = Number.isInteger(fold) ? String(fold) : fold.toFixed(1).replace(/\.0$/, '')
  return `${formatted} 折`
}

export function HomeHero({ copy, enter, english }: { copy: HomeCopy; enter: HomeEnter; english: boolean }) {
  const ref = useRef<HTMLElement>(null)
  usePointerTilt(ref)
  const [referralCode, setReferralCode] = useState('')
  const [referralBanner, setReferralBanner] = useState<HomeReferralBanner | null>(null)

  useEffect(() => {
    let active = true
    const params = new URLSearchParams(window.location.search)
    const refParam = (params.get('s') || params.get('ref') || params.get('invite') || '').trim()
    if (refParam) setReferralCode(refParam)

    const endpoint = refParam
      ? `/api/referral/preview?code=${encodeURIComponent(refParam)}`
      : '/api/referral/context'

    void fetch(endpoint, { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data?.valid || data?.namespace !== 'SHARE_CODE' || !data?.code) return
        setReferralCode((prev) => prev || String(data.code))
        setReferralBanner({
          code: String(data.code),
          referrerLabel: String(data.referrerLabel || '好友'),
          discountBps: Number(data.discountBps || 0),
          referralExtraPoints: Number(data.policy?.referralExtraPoints || 0),
        })
      })
      .catch(() => {})

    return () => { active = false }
  }, [])

  const discountLabel = referralBanner ? formatDiscountLabel(referralBanner.discountBps) : null

  return <section ref={ref} id="top" className={`lm-hero${english ? ' lm-english' : ''}`} data-ch="01" aria-labelledby="lm-hero-title">
    <div className="lm-ambient" aria-hidden="true"><i /><i /><i /></div><i className="lm-pointer-light" aria-hidden="true" /><Marquee /><Marquee reverse />
    <div className="lm-hero-inner">
      <div className="lm-hero-copy">
        <p className="lm-eyebrow" aria-hidden="true"><i />{copy.heroEyebrow}</p>
        {referralBanner ? (
          <div
            data-testid="home-referral-banner"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '8px',
              marginBottom: '14px',
              padding: '6px 12px',
              borderRadius: '999px',
              border: '1px solid rgba(255,255,255,0.16)',
              background: 'rgba(17,19,26,0.72)',
              backdropFilter: 'blur(10px)',
              fontSize: '12px',
              color: 'rgba(241,245,249,0.92)',
              maxWidth: '100%',
            }}
          >
            <Sparkles size={13} />
            <span>
              {english
                ? `Recommended by ${referralBanner.referrerLabel}${discountLabel ? ` · First-order offer included` : ' · Sign up free to enter the studio'}`
                : `来自「${referralBanner.referrerLabel}」的推荐${discountLabel ? ` · 首次开通会员立享 ${discountLabel}` : ' · 免费注册即可进入创作空间'}${referralBanner.referralExtraPoints > 0 ? ` · 另赠 +${referralBanner.referralExtraPoints} 积分` : ''}`}
            </span>
          </div>
        ) : null}
        <HomeHeadline lines={copy.headlineLines} label={copy.headline} english={english} />
        <p className="lm-hero-description">{copy.description}</p>
        <div className="lm-hero-actions">
          <Link
            className="lm-button lm-button-primary"
            href={referralCode ? { pathname: '/auth/signup', query: { s: referralCode } } : { pathname: '/auth/signup' }}
            data-testid="home-signup-personal"
            {...enter}
          >
            <Sparkles size={16} />
            <span>{copy.signup}</span>
            <ArrowUpRight size={18} />
          </Link>
          <Link
            className="lm-button"
            style={{ border: '1px solid rgba(255,255,255,0.22)', background: 'rgba(255,255,255,0.06)', color: 'inherit' }}
            href={{ pathname: '/auth/signin' }}
            data-lm-enter
            data-testid="home-enter"
            {...enter}
          >
            {copy.enter}
          </Link>
          <a className="lm-text-link" href="#flow">{copy.seeFlow}<ArrowDown /></a>
        </div>
      </div>
      <HomeTv copy={copy} />
    </div>
  </section>
}
