'use client'

import { useCallback, useEffect, useState } from 'react'

export const SCREENCAST_CLEAN_MODE_KEY = 'lm_screencast_clean_mode'
export const SCREENCAST_MODE_EVENT = 'lm:screencast-mode-change'

export function readScreencastCleanMode(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return window.localStorage.getItem(SCREENCAST_CLEAN_MODE_KEY) === '1'
  } catch {
    return false
  }
}

export function writeScreencastCleanMode(enabled: boolean): void {
  if (typeof window === 'undefined') return
  try {
    if (enabled) {
      window.localStorage.setItem(SCREENCAST_CLEAN_MODE_KEY, '1')
    } else {
      window.localStorage.removeItem(SCREENCAST_CLEAN_MODE_KEY)
    }
    window.dispatchEvent(new CustomEvent(SCREENCAST_MODE_EVENT, { detail: { enabled } }))
  } catch {
    // Ignore restricted storage contexts.
  }
}

export function useScreencastCleanMode(): [boolean, (enabled: boolean) => void] {
  const [enabled, setEnabled] = useState(false)

  useEffect(() => {
    setEnabled(readScreencastCleanMode())
    const onCustom = (event: Event) => {
      const custom = event as CustomEvent<{ enabled?: boolean }>
      if (typeof custom.detail?.enabled === 'boolean') {
        setEnabled(custom.detail.enabled)
      } else {
        setEnabled(readScreencastCleanMode())
      }
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key === SCREENCAST_CLEAN_MODE_KEY) {
        setEnabled(event.newValue === '1')
      }
    }
    window.addEventListener(SCREENCAST_MODE_EVENT, onCustom)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(SCREENCAST_MODE_EVENT, onCustom)
      window.removeEventListener('storage', onStorage)
    }
  }, [])

  const update = useCallback((next: boolean) => {
    setEnabled(next)
    writeScreencastCleanMode(next)
  }, [])

  return [enabled, update]
}
