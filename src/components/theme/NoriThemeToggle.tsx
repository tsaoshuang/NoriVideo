'use client'

import { Moon, Sun } from '@/components/ui/icons'
import { useNoriTheme } from '@/lib/theme/useNoriTheme'

export function NoriThemeToggle({ className = '' }: { className?: string }) {
  const { resolved, setPreference } = useNoriTheme()

  return (
    <div
      className={`nori-theme-toggle${className ? ` ${className}` : ''}`}
      role="group"
      aria-label="外观模式切换"
      data-testid="nori-theme-toggle"
    >
      <button
        type="button"
        className="nori-theme-toggle-btn"
        data-theme-mode="light"
        data-testid="nori-theme-toggle-light"
        aria-label="日间模式"
        aria-pressed={resolved === 'light'}
        title="切换为日间模式"
        onClick={(event) => setPreference('light', event)}
      >
        <Sun size={13} strokeWidth={2} />
        <span className="nori-theme-toggle-label">日间</span>
      </button>
      <button
        type="button"
        className="nori-theme-toggle-btn"
        data-theme-mode="dark"
        data-testid="nori-theme-toggle-dark"
        aria-label="夜间模式"
        aria-pressed={resolved === 'dark'}
        title="切换为夜间模式"
        onClick={(event) => setPreference('dark', event)}
      >
        <Moon size={13} strokeWidth={2} />
        <span className="nori-theme-toggle-label">夜间</span>
      </button>
    </div>
  )
}
