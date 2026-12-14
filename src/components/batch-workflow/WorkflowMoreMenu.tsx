'use client'

import { useEffect, useRef, useState } from 'react'
import type { ComponentProps, KeyboardEvent } from 'react'
import Link from 'next/link'
import { ViewportPopover } from '@/components/ui/viewport-popover'

type LinkHref = ComponentProps<typeof Link>['href']

export type WorkflowMoreMenuEntry =
  | {
      kind: 'item'
      id: string
      label: string
      danger?: boolean
      disabled?: boolean
      dot?: boolean
      pressed?: boolean
      href?: LinkHref
      onSelect?: () => void
    }
  | { kind: 'switch'; id: string; label: string; checked: boolean; onToggle: (next: boolean) => void }
  | { kind: 'separator'; id: string }

export function WorkflowMoreMenu({ entries }: { entries: WorkflowMoreMenuEntry[] }) {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const frame = requestAnimationFrame(() => {
      menuRef.current?.querySelector<HTMLElement>('[role^="menuitem"]:not([disabled])')?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [open])

  if (!entries.some((entry) => entry.kind !== 'separator')) return null

  const close = () => setOpen(false)

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([disabled])') ?? [])
    if (items.length === 0) return
    event.preventDefault()
    const index = items.indexOf(document.activeElement as HTMLElement)
    const next = event.key === 'ArrowDown'
      ? items[(index + 1) % items.length]
      : items[(index - 1 + items.length) % items.length]
    next.focus()
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="wf-btn wf-btn-ghost wf-btn-icon wf-more-trigger"
        aria-label="更多"
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid="wf-more-menu-trigger"
        onClick={() => setOpen((value) => !value)}
      >
        <span className="wf-more-dots" aria-hidden="true" />
      </button>

      {open ? (
        <ViewportPopover
          anchorRef={triggerRef}
          onClose={close}
          width={200}
          maxHeight={420}
          className="wf-popover wf-more-menu"
          lockAnchorWhileOpen
          onKeyDown={handleKeyDown}
          role="menu"
          aria-label="更多"
          data-testid="wf-more-menu"
        >
          <div ref={menuRef} className="wf-more-list">
            {entries.map((entry) => {
              if (entry.kind === 'separator') {
                return <div key={entry.id} className="wf-more-sep" role="separator" />
              }
              if (entry.kind === 'switch') {
                return (
                  <button
                    key={entry.id}
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={entry.checked}
                    className="wf-more-item"
                    data-testid={`wf-more-${entry.id}`}
                    onClick={() => entry.onToggle(!entry.checked)}
                  >
                    <span>{entry.label}</span>
                    <span className={`wf-more-switch${entry.checked ? ' is-on' : ''}`} aria-hidden="true" />
                  </button>
                )
              }
              const className = `wf-more-item${entry.danger ? ' is-danger' : ''}${entry.pressed ? ' is-pressed' : ''}`
              const content = (
                <>
                  <span>{entry.label}</span>
                  {entry.dot ? <span className="wf-more-item-dot" role="status" aria-label="待同步" /> : null}
                </>
              )
              if (entry.href && !entry.disabled) {
                return (
                  <Link
                    key={entry.id}
                    href={entry.href}
                    role="menuitem"
                    className={className}
                    data-testid={`wf-more-${entry.id}`}
                    onClick={() => { close(); entry.onSelect?.() }}
                  >
                    {content}
                  </Link>
                )
              }
              return (
                <button
                  key={entry.id}
                  type="button"
                  role="menuitem"
                  className={className}
                  disabled={entry.disabled}
                  data-testid={`wf-more-${entry.id}`}
                  onClick={() => { close(); entry.onSelect?.() }}
                >
                  {content}
                </button>
              )
            })}
          </div>
        </ViewportPopover>
      ) : null}
    </>
  )
}
