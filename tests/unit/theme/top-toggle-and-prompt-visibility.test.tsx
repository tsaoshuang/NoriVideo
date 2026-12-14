// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { NoriThemeToggle } from '@/components/theme/NoriThemeToggle'

function readRepo(rel: string) {
  return readFileSync(path.join(process.cwd(), rel), 'utf8')
}

describe('Top header theme switcher & light-mode MentionPromptEditor visibility', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    document.documentElement.dataset.noriTheme = 'dark'
    document.documentElement.dataset.noriThemePref = 'dark'
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: () => ({
        matches: false,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    })
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    delete document.documentElement.dataset.noriTheme
    delete document.documentElement.dataset.noriThemePref
  })

  it('switches between light and dark themes cleanly from the header toggle', () => {
    act(() => root.render(<NoriThemeToggle />))
    const lightBtn = host.querySelector<HTMLButtonElement>('[data-testid="nori-theme-toggle-light"]')
    const darkBtn = host.querySelector<HTMLButtonElement>('[data-testid="nori-theme-toggle-dark"]')
    expect(lightBtn).not.toBeNull()
    expect(darkBtn).not.toBeNull()
    expect(darkBtn?.getAttribute('aria-pressed')).toBe('true')
    expect(lightBtn?.getAttribute('aria-pressed')).toBe('false')

    act(() => lightBtn?.click())
    expect(document.documentElement.dataset.noriTheme).toBe('light')
    expect(document.documentElement.dataset.noriThemePref).toBe('light')
    expect(lightBtn?.getAttribute('aria-pressed')).toBe('true')
    expect(darkBtn?.getAttribute('aria-pressed')).toBe('false')

    act(() => darkBtn?.click())
    expect(document.documentElement.dataset.noriTheme).toBe('dark')
    expect(document.documentElement.dataset.noriThemePref).toBe('dark')
    expect(darkBtn?.getAttribute('aria-pressed')).toBe('true')
  })

  it('mounts NoriThemeToggle in both FosHeader and PlatformAdminShell top bars', () => {
    const fosShell = readRepo('src/components/frameos/FosShell.tsx')
    const fosHeaderBlock = fosShell.slice(fosShell.indexOf('export function FosHeader'), fosShell.indexOf('function NavLink'))
    expect(fosHeaderBlock).toContain('<NoriThemeToggle')
    const togglePos = fosHeaderBlock.indexOf('<NoriThemeToggle')
    const balancePos = fosHeaderBlock.indexOf('<BalancePill')
    expect(togglePos).toBeGreaterThan(-1)
    expect(balancePos).toBeGreaterThan(togglePos)

    const adminShell = readRepo('src/components/admin/PlatformAdminShell.tsx')
    const adminHeaderBlock = adminShell.slice(adminShell.indexOf('<header className="nori-admin-header">'), adminShell.indexOf('</header>'))
    expect(adminHeaderBlock).toContain('<NoriThemeToggle')
  })

  it('keeps MentionPromptEditor textarea transparent over its highlight layer in Paper v2 light mode', () => {
    const frameos = readRepo('src/styles/frameos-replica.css')
    expect(frameos).toContain('.fos-textarea:not(.mention-prompt-textarea)')
    expect(frameos).toContain('.mention-prompt-editor-layer > .fos-textarea.mention-prompt-textarea--highlighted')
    expect(frameos).not.toContain('html[data-nori-theme="light"] :is(.fos-app, .fos-viewport-theme, .nori-admin):not(.nori-force-dark) :is(.fos-input, .fos-textarea,')

    const batchCss = readRepo('src/components/batch-workflow/batch-workflow.css')
    expect(batchCss).not.toContain('html[data-theme="light"] .wf-shot-prompt-wrap')
    expect(batchCss).toContain('html[data-nori-theme="light"] .wf-shot-prompt-wrap .mention-prompt-highlight__asset')

    const canvasCss = readRepo('src/features/canvas/canvas.css')
    expect(canvasCss).toContain('.nori-canvas-video-edit-mention-editor .mention-prompt-textarea--highlighted')
    expect(canvasCss).toContain('html[data-nori-theme="light"] .nori-canvas-generator-prompt .fos-textarea.mention-prompt-textarea--highlighted')
  })

  it('keeps S2 script reference and rewrite editor panes visually aligned in Paper v2 light mode', () => {
    const batchCss = readRepo('src/components/batch-workflow/batch-workflow.css')
    expect(batchCss).not.toContain('html[data-theme="light"]')
    expect(batchCss).toContain('html[data-nori-theme="light"] .wf-s2-script-ref-box,\nhtml[data-nori-theme="light"] .wf-s2-script-editor-frame')
    expect(batchCss).toContain('html[data-nori-theme="light"] .wf-s2-pane.is-original,\nhtml[data-nori-theme="light"] .wf-s2-pane.is-rewritten')
  })
})
