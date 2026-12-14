import type { NoriResolvedTheme } from '@/lib/theme/useNoriTheme'

export function canvasThemeColors(theme: NoriResolvedTheme) {
  return theme === 'light' ? {
    background: 'rgba(23,24,28,.16)',
    edge: '#8e9098',
    minimapMask: 'rgba(246,246,243,.72)',
    minimapMaskStroke: '#2a6fbf',
    minimapStroke: '#2a6fbf',
  } : {
    background: 'rgba(163,172,255,.12)',
    edge: 'rgba(163,172,255,.4)',
    minimapMask: 'rgba(4,6,10,.58)',
    minimapMaskStroke: 'rgba(126,159,255,.92)',
    minimapStroke: 'rgba(255,255,255,.2)',
  }
}
