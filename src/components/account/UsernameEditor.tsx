'use client'

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { AppIcon } from '@/components/ui/icons'
import { apiFetch } from '@/lib/api-fetch'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import { notify } from '@/lib/ui/feedback'

const PHONE_USERNAME_REGEX = /^(?:\+?86|0086)?1[3-9]\d{9}$/

export interface UsernameEditorLabels {
  editButton?: string
  saveButton?: string
  savingButton?: string
  cancelButton?: string
  placeholder?: string
  hint?: string
  savedNotice?: string
  saveFailed?: string
  errorLength?: string
  errorChars?: string
  errorDeletedPrefix?: string
  errorPhone?: string
}

export interface UsernameEditorProps {
  currentUsername: string
  canEdit: boolean
  variant?: 'modal' | 'sidebar'
  onSaved?: (nextUsername: string) => void | Promise<unknown>
  labels?: UsernameEditorLabels
}

const DEFAULT_LABELS: Required<UsernameEditorLabels> = {
  editButton: '修改用户名', saveButton: '保存', savingButton: '保存中…', cancelButton: '取消',
  placeholder: '输入新用户名（2-64个字符）', hint: '支持中英文、数字及常用符号（2–64 位），不可使用手机号',
  savedNotice: '用户名已修改', saveFailed: '修改用户名失败，请稍后重试',
  errorLength: '用户名长度需为 2 至 64 个字符', errorChars: '用户名不能包含控制字符或 < > 符号',
  errorDeletedPrefix: '用户名不能以 deleted- 开头', errorPhone: '为保护隐私，不能直接使用手机号作为用户名',
}

const VARIANT_STYLES = {
  modal: {
    idleWrap: 'flex items-center justify-end gap-2',
    savedText: 'text-[11px] text-[var(--fos-success)]',
    editBtn: 'fos-btn fos-btn-ghost fos-btn-sm',
    form: 'space-y-2 rounded-[8px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)] p-3',
    input: 'fos-input h-8 w-full text-[13px]',
    hint: 'text-[11px] text-[var(--fos-text-4)]',
    alert: 'rounded-[8px] border border-[color-mix(in_srgb,var(--fos-danger)_28%,transparent)] bg-[var(--fos-danger-soft)] px-3 py-1.5 text-[12px] text-[var(--fos-danger-text)]',
    cancelBtn: 'fos-btn fos-btn-ghost fos-btn-sm',
    saveBtn: 'fos-btn fos-btn-primary fos-btn-sm',
  },
  sidebar: {
    idleWrap: 'flex items-center justify-between gap-2',
    savedText: 'text-[11px] text-emerald-400',
    editBtn: 'inline-flex items-center gap-1 rounded border border-white/12 bg-white/5 px-2 py-1 text-[11px] font-medium text-white/80 transition-colors hover:bg-white/10 hover:text-white',
    form: 'space-y-2 rounded-md border border-white/12 bg-white/4 p-2.5',
    input: 'h-8 w-full rounded border border-white/15 bg-black/25 px-2.5 text-xs text-white placeholder:text-white/35 focus:border-[rgb(var(--nori-primary))] focus:outline-none disabled:opacity-50',
    hint: 'text-[11px] leading-4 text-white/45',
    alert: 'rounded border border-[rgb(var(--nori-s-ff6b6b))]/30 bg-[rgb(var(--nori-s-ff6b6b))]/10 px-2.5 py-1.5 text-[11px] text-[rgb(var(--nori-t-ffb1b1))]',
    cancelBtn: 'inline-flex h-7 items-center justify-center rounded border border-white/12 bg-white/5 px-2.5 text-xs text-white/75 transition-colors hover:bg-white/10 disabled:opacity-50',
    saveBtn: 'inline-flex h-7 items-center justify-center rounded bg-[var(--fos-brand-solid)] px-2.5 text-xs font-medium text-on-brand transition-opacity hover:opacity-90 disabled:opacity-50',
  },
} as const

function hasDisallowedUsernameChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || code === 0x7f || value[i] === '<' || value[i] === '>') return true
  }
  return false
}

export function validateUsernameInput(raw: string, labels?: UsernameEditorLabels): string | null {
  const trimmed = raw.trim()
  if (trimmed.length < 2 || trimmed.length > 64) return labels?.errorLength ?? DEFAULT_LABELS.errorLength
  if (hasDisallowedUsernameChars(trimmed)) return labels?.errorChars ?? DEFAULT_LABELS.errorChars
  if (trimmed.toLowerCase().startsWith('deleted-')) return labels?.errorDeletedPrefix ?? DEFAULT_LABELS.errorDeletedPrefix
  const compactPhone = trimmed.replace(/[\s\-()]/g, '')
  if (PHONE_USERNAME_REGEX.test(trimmed) || PHONE_USERNAME_REGEX.test(compactPhone)) return labels?.errorPhone ?? DEFAULT_LABELS.errorPhone
  return null
}

export function UsernameEditor({ currentUsername, canEdit, variant = 'modal', onSaved, labels }: UsernameEditorProps) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(currentUsername)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [savedNoticeVisible, setSavedNoticeVisible] = useState(false)
  const savingRef = useRef(false)

  useEffect(() => {
    if (!editing) setDraft(currentUsername)
  }, [currentUsername, editing])

  if (!canEdit) return null

  const text = { ...DEFAULT_LABELS, ...labels }
  const styles = VARIANT_STYLES[variant]

  const openEdit = () => { setDraft(currentUsername); setError(''); setSavedNoticeVisible(false); setEditing(true) }
  const cancelEdit = () => { if (!savingRef.current) { setEditing(false); setDraft(currentUsername); setError('') } }

  const submitUsername = async () => {
    if (savingRef.current) return
    const trimmed = draft.trim()
    const validationError = validateUsernameInput(trimmed, labels)
    if (validationError) { setError(validationError); return }

    savingRef.current = true
    setSaving(true)
    setError('')
    try {
      const response = await apiFetch('/api/user/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: trimmed }),
      })
      if (!response.ok) { setError(await readApiErrorMessage(response, text.saveFailed)); return }
      const payload = (await response.json().catch(() => null)) as { username?: string } | null
      const nextUsername = typeof payload?.username === 'string' && payload.username.trim() ? payload.username.trim() : trimmed
      setEditing(false)
      setDraft(nextUsername)
      setSavedNoticeVisible(true)
      notify(text.savedNotice, 'success')
      try { await onSaved?.(nextUsername) } catch { /* ignore post-save refresh failure */ }
    } catch (submitError) {
      setError(submitError instanceof Error && submitError.message ? submitError.message : text.saveFailed)
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancelEdit(); return }
    if (event.key === 'Enter') { event.preventDefault(); void submitUsername() }
  }

  if (!editing) {
    return (
      <div className={styles.idleWrap}>
        {savedNoticeVisible ? <span data-testid="username-saved-status" className={styles.savedText}>{text.savedNotice}</span> : null}
        <button type="button" data-testid="edit-username-button" onClick={openEdit} className={styles.editBtn}>
          <AppIcon name="edit" className="h-3 w-3" /><span>{text.editButton}</span>
        </button>
      </div>
    )
  }

  return (
    <form onSubmit={(event: FormEvent) => { event.preventDefault(); void submitUsername() }} className={styles.form}>
      <input
        autoFocus
        type="text"
        data-testid="edit-username-input"
        value={draft}
        maxLength={64}
        disabled={saving}
        placeholder={text.placeholder}
        aria-label={text.placeholder}
        aria-invalid={error ? true : undefined}
        onChange={(event) => { setDraft(event.target.value); if (error) setError('') }}
        onKeyDown={handleKeyDown}
        className={styles.input}
      />
      <p className={styles.hint}>{text.hint}</p>
      {error ? <div role="alert" className={styles.alert}>{error}</div> : null}
      <div className="flex items-center justify-end gap-2">
        <button type="button" data-testid="cancel-username-button" disabled={saving} onClick={cancelEdit} className={styles.cancelBtn}>{text.cancelButton}</button>
        <button type="submit" data-testid="save-username-button" disabled={saving} className={styles.saveBtn}>{saving ? text.savingButton : text.saveButton}</button>
      </div>
    </form>
  )
}
