'use client'

import { useCallback, useEffect, useState } from 'react'

export type NoriThemePreference = 'dark' | 'light' | 'system'
export type NoriResolvedTheme = 'dark' | 'light'

type ThemeSwitchOrigin = { clientX: number; clientY: number; currentTarget: HTMLElement }
let activeThemeTransition: ViewTransition | undefined
let themeSwitchSequence = 0

export function systemTheme(): NoriResolvedTheme {
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
}

export function applyNoriTheme(preference: NoriThemePreference) {
  const root = document.documentElement
  const resolved = preference === 'system' ? systemTheme() : preference
  if (root.dataset.noriThemePref !== preference) root.dataset.noriThemePref = preference
  if (root.dataset.noriTheme !== resolved) root.dataset.noriTheme = resolved
  document.cookie = `nori-theme=${preference}; Path=/; Max-Age=31536000; SameSite=Lax`
  document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((meta) => { meta.content = resolved === 'light' ? '#f5f6fa' : '#0d0d0d' })
}

export function useNoriTheme() {
  const [preference, setPreferenceState] = useState<NoriThemePreference>('dark')
  const [resolved, setResolved] = useState<NoriResolvedTheme>('dark')
  useEffect(() => {
    const root = document.documentElement
    const sync = () => {
      const pref = root.dataset.noriThemePref
      setPreferenceState(pref === 'light' || pref === 'system' ? pref : 'dark')
      setResolved(root.dataset.noriTheme === 'light' ? 'light' : 'dark')
    }
    const observer = new MutationObserver(sync)
    observer.observe(root, { attributes: true, attributeFilter: ['data-nori-theme', 'data-nori-theme-pref'] })
    const media = window.matchMedia('(prefers-color-scheme: light)')
    const change = () => { if (root.dataset.noriThemePref === 'system') root.dataset.noriTheme = systemTheme() }
    media.addEventListener('change', change)
    sync()
    return () => { observer.disconnect(); media.removeEventListener('change', change) }
  }, [])
  const setPreference = useCallback((next: NoriThemePreference, origin?: ThemeSwitchOrigin) => {
    const root = document.documentElement
    const sequence = ++themeSwitchSequence
    const nextTheme = next === 'system' ? systemTheme() : next
    const update = () => {
      if (sequence !== themeSwitchSequence) return
      applyNoriTheme(next)
      setPreferenceState(next)
      setResolved(root.dataset.noriTheme === 'light' ? 'light' : 'dark')
    }
    if (!origin || !document.startViewTransition || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      activeThemeTransition?.skipTransition()
      update()
      return
    }
    if (root.dataset.noriTheme === nextTheme && !activeThemeTransition) {
      update()
      return
    }
    const rect = origin.clientX === 0 && origin.clientY === 0 ? origin.currentTarget.getBoundingClientRect() : null
    const x = rect ? rect.left + rect.width / 2 : origin.clientX
    const y = rect ? rect.top + rect.height / 2 : origin.clientY
    const radius = Math.ceil(Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y)))
    activeThemeTransition?.skipTransition()
    // Batch the reveal geometry and theme into the new snapshot. Writing inherited
    // variables before capture would invalidate styles across the old page too.
    const transition = document.startViewTransition(() => {
      if (sequence !== themeSwitchSequence) return
      root.style.setProperty('--nori-theme-switch-center', `${x}px ${y}px`)
      root.style.setProperty('--nori-theme-switch-radius', `${radius}px`)
      root.classList.add('nori-theme-switching')
      update()
    })
    activeThemeTransition = transition
    const cleanup = () => {
      if (activeThemeTransition !== transition) return
      activeThemeTransition = undefined
      root.classList.remove('nori-theme-switching')
      root.style.removeProperty('--nori-theme-switch-center')
      root.style.removeProperty('--nori-theme-switch-radius')
    }
    void transition.ready.catch(() => undefined)
    void transition.finished.then(cleanup, cleanup)
  }, [])
  return { preference, resolved, setPreference }
}
