'use client'

import { AppIcon } from '@/components/ui/icons'

interface SubaccountSearchInputProps {
  value: string
  onChange: (value: string) => void
  totalCount: number
  filteredCount: number
  placeholder?: string
  testId?: string
  clearTestId?: string
  countTestId?: string
}

/** Shared search input + match counter for Team Management subaccount tables. */
export function SubaccountSearchInput({
  value,
  onChange,
  totalCount,
  filteredCount,
  placeholder = '搜索子账号、身份、状态…',
  testId = 'account-search-input',
  clearTestId = 'account-search-clear',
  countTestId = 'account-search-count',
}: SubaccountSearchInputProps) {
  const normalized = value.trim()
  return (
    <>
      <label className="fos-accounts-search works-search" aria-label="搜索子账号">
        <AppIcon name="search" className="h-4 w-4 shrink-0" />
        <input
          type="search"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && value) {
              event.preventDefault()
              onChange('')
            }
          }}
          placeholder={placeholder}
          aria-label="搜索子账号"
          data-testid={testId}
        />
        {value ? (
          <button
            type="button"
            onClick={() => onChange('')}
            aria-label="清空子账号搜索"
            title="清空搜索"
            data-testid={clearTestId}
          >
            <AppIcon name="close" className="h-3.5 w-3.5" />
          </button>
        ) : null}
      </label>
      {normalized ? (
        <span className="text-[11px] text-[var(--fos-text-3)]" data-testid={countTestId}>
          匹配 {filteredCount} / {totalCount} 人
        </span>
      ) : null}
    </>
  )
}
