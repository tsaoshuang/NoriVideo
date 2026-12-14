'use client'

import { useEffect } from 'react'
import { apiFetch } from '@/lib/api-fetch'

export function ReferralCaptureBootstrap() {
  useEffect(() => {
    if (typeof window === 'undefined') return
    const params = new URLSearchParams(window.location.search)
    const rawCode = (params.get('s') || params.get('ref') || params.get('invite') || '').trim().toUpperCase()
    if (!rawCode || rawCode.length < 4 || rawCode.length > 24) return

    const dedupeKey = `nori:ref_touched:${rawCode}`
    try {
      if (window.sessionStorage.getItem(dedupeKey) === '1') return
      window.sessionStorage.setItem(dedupeKey, '1')
    } catch {
      // Ignore storage access restriction.
    }

    const utmSource = params.get('utm_source')?.trim() || null
    const utmCampaign = params.get('utm_campaign')?.trim() || null
    const landingPath = window.location.pathname.slice(0, 255)

    void apiFetch('/api/referral/touch', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-silent-paywall': '1',
      },
      body: JSON.stringify({
        code: rawCode,
        utmSource,
        utmCampaign,
        landingPath,
      }),
    }).catch(() => {})
  }, [])

  return null
}
