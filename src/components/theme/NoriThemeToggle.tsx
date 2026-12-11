'use client'

import { useNoriTheme } from '@/lib/theme/useNoriTheme'

function SunIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
    </svg>
  )
}

function MoonIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
    </svg>
  )
}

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
        <SunIcon />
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
        <MoonIcon />
        <span className="nori-theme-toggle-label">夜间</span>
      </button>
    </div>
  )
}
