// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VisualStylePickerModal } from '@/components/batch-workflow/VisualStylePickerModal'
import { WORKFLOW_VISUAL_STYLE_PRESETS } from '@/lib/batch-workflow/visual-styles'

vi.mock('@/components/ui/icons', () => ({ AppIcon: () => null }))
vi.mock('@/components/frameos/ViewportDialogLayer', () => ({
  ViewportDialogLayer: ({ children }: { children: ReactNode }) => <>{children}</>,
}))

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('VisualStylePickerModal', () => {
  it('renders all 20 preset cards and selects a preset with its bound system prompt', () => {
    const onSelect = vi.fn()
    const onClose = vi.fn()
    act(() => {
      root.render(
        <VisualStylePickerModal
          open
          selectedStyleId={null}
          onSelect={onSelect}
          onClose={onClose}
        />,
      )
    })

    const cards = host.querySelectorAll('.wf-style-card')
    expect(cards.length).toBe(WORKFLOW_VISUAL_STYLE_PRESETS.length)

    const target = host.querySelector<HTMLButtonElement>('[data-testid="wf-style-card-republican-wong-kar-wai"]')
    expect(target).not.toBeNull()
    act(() => { target?.click() })

    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({
      visualStyleId: 'republican-wong-kar-wai',
      visualStyleName: '民国旧影-王家卫',
      visualStylePrompt: expect.stringContaining('花样年华'),
    }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('supports clearing back to follow-source and applying a custom visual style', () => {
    const onSelect = vi.fn()
    const onClose = vi.fn()
    act(() => {
      root.render(
        <VisualStylePickerModal
          open
          selectedStyleId="realistic-modern"
          onSelect={onSelect}
          onClose={onClose}
        />,
      )
    })

    const clearBtn = host.querySelector<HTMLButtonElement>('[data-testid="wf-style-clear"]')
    act(() => { clearBtn?.click() })
    expect(onSelect).toHaveBeenCalledWith({
      visualStyleId: null,
      visualStyleName: null,
      visualStylePrompt: null,
    })

    const toggleCustom = host.querySelector<HTMLButtonElement>('[data-testid="wf-style-custom-toggle"]')
    act(() => { toggleCustom?.click() })

    const input = host.querySelector<HTMLInputElement>('.wf-style-custom-box input')!
    const textarea = host.querySelector<HTMLTextAreaElement>('.wf-style-custom-box textarea')!
    act(() => {
      const setInput = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setInput?.call(input, '水墨武侠')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      const setTextarea = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
      setTextarea?.call(textarea, '水墨飞白写意江湖，黑白留白配一点朱红')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })

    const applyBtn = host.querySelector<HTMLButtonElement>('[data-testid="wf-style-custom-apply"]')
    act(() => { applyBtn?.click() })
    expect(onSelect).toHaveBeenLastCalledWith({
      visualStyleId: 'custom',
      visualStyleName: '水墨武侠',
      visualStylePrompt: '水墨飞白写意江湖，黑白留白配一点朱红',
    })
  })
})
