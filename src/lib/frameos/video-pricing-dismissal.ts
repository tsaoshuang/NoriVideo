export const VIDEO_PRICING_DISMISS_STORAGE_KEY = 'nori:video-pricing-announcement-dismissed'

export function readVideoPricingDismissedKey(): string | null {
  try {
    if (typeof window === 'undefined') return null
    return window.sessionStorage.getItem(VIDEO_PRICING_DISMISS_STORAGE_KEY)
  } catch {
    return null
  }
}

export function writeVideoPricingDismissedKey(key: string): void {
  try {
    if (typeof window === 'undefined') return
    window.sessionStorage.setItem(VIDEO_PRICING_DISMISS_STORAGE_KEY, key)
  } catch {
    // Ignore storage access errors in restricted browsing contexts.
  }
}

export function clearVideoPricingAnnouncementDismissal(): void {
  try {
    if (typeof window === 'undefined') return
    window.sessionStorage.removeItem(VIDEO_PRICING_DISMISS_STORAGE_KEY)
  } catch {
    // Ignore storage access errors in restricted browsing contexts.
  }
}
