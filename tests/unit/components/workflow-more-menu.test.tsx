// @vitest-environment happy-dom
import { act } from 'react'
import type { ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkflowMoreMenu, type WorkflowMoreMenuEntry } from '@/components/batch-workflow/WorkflowMoreMenu'

vi.mock('next/link', () => ({
  default: ({ children, href, ...rest }: { children: ReactNode; href: unknown }) => <a href={typeof href === 'string' ? href : '#'} {...rest}>{children}</a>,
}))
vi.mock('@/components/ui/viewport-popover', () => ({
  ViewportPopover: ({ children, onClose, onKeyDown, ...rest }: { children: ReactNode; onClose: () => void; onKeyDown?: (e: never) => void } & Record<string, unknown>) => (
    <div
      role={rest.role as string}
      data-testid={rest['data-testid'] as string}
      onKeyDown={(event) => { onKeyDown?.(event as never); if (event.key === 'Escape') onClose() }}
    >{children}</div>
  ),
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

const click = (testId: string) => act(() => {
  document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
})

describe('WorkflowMoreMenu', () => {
  it('renders nothing when there are no actionable entries', () => {
    act(() => root.render(<WorkflowMoreMenu entries={[{ kind: 'separator', id: 's' }]} />))
    expect(document.querySelector('[data-testid="wf-more-menu-trigger"]')).toBeNull()
  })

  it('opens, runs an item, and closes after selection', () => {
    const onAdd = vi.fn()
    const entries: WorkflowMoreMenuEntry[] = [{ kind: 'item', id: 'add', label: '加一条视频', onSelect: onAdd }]
    act(() => root.render(<WorkflowMoreMenu entries={entries} />))
    expect(document.querySelector('[data-testid="wf-more-menu"]')).toBeNull()
    click('wf-more-menu-trigger')
    expect(document.querySelector('[data-testid="wf-more-menu"]')?.getAttribute('role')).toBe('menu')
    click('wf-more-add')
    expect(onAdd).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[data-testid="wf-more-menu"]')).toBeNull()
  })

  it('toggles the expert switch with the next value', () => {
    const onToggle = vi.fn()
    act(() => root.render(<WorkflowMoreMenu entries={[{ kind: 'switch', id: 'expert', label: '专家模式', checked: false, onToggle }]} />))
    click('wf-more-menu-trigger')
    click('wf-more-expert')
    expect(onToggle).toHaveBeenCalledWith(true)
  })

  it('does not fire disabled items', () => {
    const onSelect = vi.fn()
    act(() => root.render(<WorkflowMoreMenu entries={[{ kind: 'item', id: 'refresh', label: '刷新', disabled: true, onSelect }]} />))
    click('wf-more-menu-trigger')
    click('wf-more-refresh')
    expect(onSelect).not.toHaveBeenCalled()
  })
})
