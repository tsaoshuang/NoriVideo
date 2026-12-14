'use client'

import { useEffect, useState, type FormEvent } from 'react'
import { Link } from '@/i18n/navigation'
import { UsernameEditor } from '@/components/account/UsernameEditor'
import { AppIcon } from '@/components/ui/icons'
import { useDismissableDialog } from '@/components/ui/useDismissableDialog'
import { ViewportDialogLayer } from '@/components/frameos/ViewportDialogLayer'
import {
  FeedbackImageUploader,
  collectFeedbackBrowserContext,
  useFeedbackAttachments,
} from '@/components/workspace/FeedbackImageUploader'
import { apiFetch } from '@/lib/api-fetch'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import { APP_VERSION } from '@/lib/app-meta'
import { notify } from '@/lib/ui/feedback'
import { useNoriTheme } from '@/lib/theme/useNoriTheme'

const THEME_OPTIONS = [['dark', '深色'], ['light', '日间'], ['system', '跟随系统']] as const

const FEEDBACK_TYPES = [
  ['bug', '页面问题'],
  ['quality', '生成质量'],
  ['workflow', '流程卡住'],
  ['idea', '改进建议'],
] as const
const FEEDBACK_LIMIT = 2000

function ModalShell({ title, subtitle, width = 1000, dirty = false, busy = false, children, onClose }: { title: string; subtitle?: string; width?: number; dirty?: boolean; busy?: boolean; children: React.ReactNode; onClose: () => void }) {
  const { requestClose, onBackdropMouseDown } = useDismissableDialog({ onClose, dirty, busy })
  return (
    <ViewportDialogLayer>
      <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-y-auto bg-black/55 p-6 pt-[8vh]" onMouseDown={onBackdropMouseDown}>
        <div className="w-full rounded-[12px] border border-[var(--fos-border-mid)] bg-[var(--fos-bg-3)] p-6 shadow-2xl" style={{ maxWidth: width }} role="dialog" aria-modal="true" aria-label={title}>
          <div className="mb-5 flex items-start justify-between">
            <div>
              <h3 className="text-[18px] font-bold text-[var(--fos-text-1)]">{title}</h3>
              {subtitle ? <p className="mt-1 text-[13px] text-[var(--fos-text-3)]">{subtitle}</p> : null}
            </div>
            <button type="button" aria-label="关闭" disabled={busy} onClick={() => void requestClose()} className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--fos-text-4)] hover:bg-[var(--fos-fill-mid)] hover:text-[var(--fos-text-1)]">
              <AppIcon name="close" className="h-4 w-4" />
            </button>
          </div>
          {children}
        </div>
      </div>
    </ViewportDialogLayer>
  )
}

export function FeedbackModal({ onClose }: { onClose: () => void }) {
  const [type, setType] = useState<(typeof FEEDBACK_TYPES)[number][0]>('bug')
  const [description, setDescription] = useState('')
  const [contact, setContact] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const uploader = useFeedbackAttachments()
  const { handleClipboardPaste } = uploader
  const text = description.trim()
  const canSubmit = Boolean((text || uploader.uploadedAttachments.length > 0) && !uploader.isUploading && !submitting)

  useEffect(() => {
    const onWindowPaste = (event: ClipboardEvent) => {
      if (event.defaultPrevented || submitting) return
      if (handleClipboardPaste(event.clipboardData)) {
        event.preventDefault()
      }
    }
    window.addEventListener('paste', onWindowPaste)
    return () => window.removeEventListener('paste', onWindowPaste)
  }, [submitting, handleClipboardPaste])

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!canSubmit) return
    if (uploader.hasFailedUploads) {
      setError('有截图尚未上传成功，请点击重试或移除后再提交')
      return
    }
    setSubmitting(true)
    setError('')
    try {
      const finalDescription = text
        ? (contact.trim() ? `${text}\n\n联系方式：${contact.trim()}` : text)
        : (contact.trim() ? `（附图反馈）\n\n联系方式：${contact.trim()}` : '（附图反馈）')
      const finalTitle = text
        ? text.split('\n')[0].slice(0, 40)
        : `截图反馈（${uploader.uploadedAttachments.length} 张）`
      const response = await apiFetch('/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type,
          title: finalTitle,
          description: finalDescription,
          route: `${window.location.pathname}${window.location.search}`,
          userAgent: navigator.userAgent,
          attachments: uploader.uploadedAttachments.map(({ key, mimeType, name, size, width, height }) => ({
            key,
            mimeType,
            name,
            size,
            width,
            height,
          })),
          context: collectFeedbackBrowserContext(APP_VERSION),
        }),
      })
      if (!response.ok) throw new Error(await readApiErrorMessage(response, '提交失败，请稍后重试'))
      notify('感谢反馈，我们已收到', 'success')
      onClose()
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : '提交失败，请稍后重试')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <ModalShell
      title="提交反馈"
      subtitle="遇到问题或有想法都可以告诉我们，支持直接粘贴截图，会自动附上当前页面信息"
      width={660}
      dirty={Boolean(text || contact.trim() || uploader.items.length > 0)}
      busy={submitting || uploader.isUploading}
      onClose={onClose}
    >
      <form className="space-y-4" onSubmit={(event) => void submit(event)} onPaste={uploader.handleReactPaste}>
        <div>
          <div className="mb-2 text-[13px] font-bold text-[var(--fos-text-1)]">反馈类型</div>
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="反馈类型">
            {FEEDBACK_TYPES.map(([value, label]) => (
              <button key={value} type="button" role="radio" aria-checked={type === value} onClick={() => setType(value)}
                className={`h-8 rounded-[8px] border px-3 text-[13px] transition-colors ${type === value ? 'border-transparent bg-[var(--fos-brand-solid)] font-semibold text-on-brand' : 'border-[var(--fos-border-strong)] text-[var(--fos-text-2)] hover:border-[var(--fos-primary-border)] hover:text-[var(--fos-text-1)]'}`}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <label className="block">
          <span className="mb-2 block text-[13px] font-bold text-[var(--fos-text-1)]">详细描述</span>
          <span className="relative block">
            <textarea className="fos-textarea" style={{ minHeight: 136 }} maxLength={FEEDBACK_LIMIT} value={description} onChange={(event) => setDescription(event.target.value)} autoFocus
              placeholder="发生了什么？你期望的结果是什么？可以直接按 Ctrl+V / ⌘+V 粘贴截图，附带操作步骤能帮我们更快定位修复。" />
            <span className="pointer-events-none absolute bottom-2 right-3 text-[12px] text-[var(--fos-text-4)]">{description.length} / {FEEDBACK_LIMIT}</span>
          </span>
        </label>
        <FeedbackImageUploader
          items={uploader.items}
          limitNotice={uploader.limitNotice}
          maxImages={uploader.maxImages}
          disabled={submitting}
          onAddFiles={uploader.addFiles}
          onRetry={uploader.retryItem}
          onRemove={uploader.removeItem}
        />
        <label className="block">
          <span className="mb-2 flex items-center gap-2">
            <span className="text-[13px] font-bold text-[var(--fos-text-1)]">联系方式</span>
            <span className="rounded bg-[var(--fos-fill-soft)] px-1.5 py-0.5 text-[11px] text-[var(--fos-text-4)]">选填</span>
          </span>
          <input className="fos-input" value={contact} onChange={(event) => setContact(event.target.value)} maxLength={80} placeholder="微信或邮箱，方便我们回复您" />
        </label>
        {error ? <div role="alert" className="rounded-[8px] border border-[color-mix(in_srgb,var(--fos-danger)_28%,transparent)] bg-[var(--fos-danger-soft)] px-3 py-2 text-[12px] text-[var(--fos-danger-text)]">{error}</div> : null}
        <div className="flex items-center justify-end gap-3">
          {!text && uploader.uploadedAttachments.length === 0 ? (
            <span className="mr-auto text-[12px] text-[var(--fos-text-4)]">
              {uploader.isUploading ? '正在上传截图…' : '填写描述或粘贴截图后即可提交'}
            </span>
          ) : uploader.isUploading ? (
            <span className="mr-auto text-[12px] text-[var(--fos-text-3)]">正在上传截图…</span>
          ) : null}
          <button type="button" onClick={onClose} disabled={submitting} className="fos-btn fos-btn-ghost">取消</button>
          <button type="submit" disabled={!canSubmit} className="fos-btn fos-btn-primary">
            <AppIcon name={submitting ? 'loader' : 'arrowRight'} className={`h-3.5 w-3.5${submitting ? ' animate-spin' : ''}`} />{submitting ? '提交中…' : '提交反馈'}
          </button>
        </div>
      </form>
    </ModalShell>
  )
}

export function AccountModal({
  account,
  membershipTier: _membershipTier = 'free',
  workspaceMode = 'team',
  showSelfServeBilling = false,
  isEnrolledDealer = false,
  isInviteIssuer = false,
  screencastCleanMode = false,
  onToggleScreencastCleanMode,
  canOpsDistribution = false,
  canEditUsername = false,
  onUsernameUpdated,
  phoneMasked,
  inviteCode,
  onLogout,
  onClose,
}: {
  account: string
  membershipTier?: string
  workspaceMode?: 'personal' | 'team'
  showSelfServeBilling?: boolean
  isEnrolledDealer?: boolean
  isInviteIssuer?: boolean
  screencastCleanMode?: boolean
  onToggleScreencastCleanMode?: (enabled: boolean) => void
  canOpsDistribution?: boolean
  canEditUsername?: boolean
  onUsernameUpdated?: (nextUsername: string) => void | Promise<unknown>
  phoneMasked?: string | null
  inviteCode?: string | null
  onLogout: () => void
  onClose: () => void
}) {
  const { preference, setPreference } = useNoriTheme()
  const [displayAccount, setDisplayAccount] = useState(account)
  const spaceLabel = workspaceMode === 'personal' ? '个人版空间' : '团队版空间'

  useEffect(() => {
    setDisplayAccount(account)
  }, [account])

  const copyShareLink = async () => {
    if (!inviteCode) return
    try {
      const link = `${window.location.origin}/?s=${encodeURIComponent(inviteCode)}`
      await navigator.clipboard.writeText(link)
      notify('已复制分享链接', 'success')
    } catch {
      notify('复制失败，请手动复制', 'error')
    }
  }

  const copyInvite = async () => {
    if (!inviteCode) return
    try {
      await navigator.clipboard.writeText(inviteCode)
      notify('已复制我的分享码', 'success')
    } catch {
      notify('复制失败，请手动复制', 'error')
    }
  }

  return (
    <ModalShell title="个人中心" width={620} onClose={onClose}>
      <div className="space-y-4">
        <div className="rounded-[12px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-1)] p-5">
          <div className="mb-4 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className="flex h-9 w-9 items-center justify-center rounded-[10px] bg-[var(--fos-primary-soft)] text-[var(--fos-primary-text)]"><AppIcon name="userCircle" className="h-5 w-5" /></span>
              <span className="text-[15px] font-bold text-[var(--fos-text-1)]">账号信息</span>
            </div>
            <span className="rounded-full border border-[var(--fos-primary-border)] bg-[var(--fos-primary-soft)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--fos-primary-text)]">
              {spaceLabel} · 全站统一单价
            </span>
          </div>
          <div className="space-y-2.5 border-t border-[var(--fos-border-soft)] pt-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[13px] text-[var(--fos-text-3)]">账号</span>
              <span data-testid="account-modal-username" className="text-[14px] font-bold text-[var(--fos-text-1)]">{displayAccount}</span>
            </div>
            {canEditUsername ? (
              <UsernameEditor
                variant="modal"
                currentUsername={displayAccount}
                canEdit={true}
                onSaved={async (next) => {
                  setDisplayAccount(next)
                  await onUsernameUpdated?.(next)
                }}
              />
            ) : null}
            {phoneMasked ? (
              <div className="flex items-center justify-between">
                <span className="text-[13px] text-[var(--fos-text-3)]">绑定手机</span>
                <span className="text-[13px] font-medium text-[var(--fos-text-2)]">{phoneMasked}</span>
              </div>
            ) : null}
            {inviteCode ? (
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13px] text-[var(--fos-text-3)]">分享给好友</span>
                <div className="flex items-center gap-2">
                  <code className="rounded bg-[var(--fos-fill-soft)] px-2 py-0.5 font-mono text-[12px] text-[var(--fos-text-1)]">{inviteCode}</code>
                  <button type="button" onClick={() => void copyInvite()} className="fos-btn fos-btn-ghost fos-btn-sm">
                    <AppIcon name="copy" className="h-3.5 w-3.5" />复制码
                  </button>
                  <button type="button" onClick={() => void copyShareLink()} className="fos-btn fos-btn-ghost fos-btn-sm">
                    复制链接
                  </button>
                </div>
              </div>
            ) : null}
          </div>
          {showSelfServeBilling || isInviteIssuer ? (
            <div className="mt-4 flex flex-wrap justify-end gap-2 border-t border-[var(--fos-border-soft)] pt-3">
              {isInviteIssuer ? (
                <Link
                  href={{ pathname: '/invites' }}
                  onClick={onClose}
                  data-testid="account-modal-invites-link"
                  className="inline-flex h-7 items-center justify-center gap-1.5 rounded-[8px] border border-[color-mix(in_srgb,var(--fos-warning)_35%,transparent)] bg-[var(--fos-warning-soft)] px-2.5 text-[12px] font-semibold text-[var(--fos-warning)] transition-colors hover:brightness-95"
                >
                  <AppIcon name="sparkles" className="h-3.5 w-3.5" />前往我的邀请码 / 发码中心
                </Link>
              ) : null}
              {showSelfServeBilling ? (
                <Link href={{ pathname: '/billing' }} onClick={onClose} className="fos-btn fos-btn-primary fos-btn-sm">
                  <AppIcon name="diamond" className="h-3.5 w-3.5" />前往算力充值
                </Link>
              ) : null}
            </div>
          ) : null}
        </div>
        {(isEnrolledDealer || isInviteIssuer || screencastCleanMode) && onToggleScreencastCleanMode ? (
          <div className="rounded-[12px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-1)] p-5">
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-[14px] font-bold text-[var(--fos-text-1)]">教学录屏纯净模式</div>
                <div className="mt-0.5 text-[12px] text-[var(--fos-text-4)]">
                  开启后隐藏顶部与侧栏「我的邀请码 / 发码中心」入口，录课或屏幕共享时保持界面纯净；可在此随时恢复。
                </div>
              </div>
              <button
                type="button"
                onClick={() => onToggleScreencastCleanMode(!screencastCleanMode)}
                className={`fos-btn fos-btn-sm shrink-0 ${screencastCleanMode ? 'fos-btn-primary' : 'fos-btn-ghost'}`}
              >
                {screencastCleanMode ? '已开启 · 恢复入口' : '立即开启'}
              </button>
            </div>
          </div>
        ) : null}
        <div className="rounded-[12px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-1)] p-5">
          <div className="mb-4 flex items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-[10px] bg-[var(--fos-primary-soft)] text-[var(--fos-primary-text)]"><AppIcon name="lock" className="h-5 w-5" /></span>
            <span className="text-[15px] font-bold text-[var(--fos-text-1)]">登录方式</span>
          </div>
          <div className="border-t border-[var(--fos-border-soft)] pt-4">
            <div className="text-[13px] font-bold text-[var(--fos-text-1)]">{phoneMasked ? '支持手机号验证码快捷登录' : '已设置登录密码'}</div>
            <div className="mt-0.5 text-[12px] text-[var(--fos-text-4)]">{phoneMasked ? '全站统一单价，可在算力充值中心按需补充永久积分。' : '可使用账号+密码方式登录'}</div>
          </div>
        </div>
        <div className="rounded-[12px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-1)] p-5">
          <div className="mb-4 text-[15px] font-bold text-[var(--fos-text-1)]">外观</div>
          <div className="flex gap-2 border-t border-[var(--fos-border-soft)] pt-4" role="radiogroup" aria-label="外观">
            {THEME_OPTIONS.map(([value, label]) => <button key={value} type="button" role="radio" aria-checked={preference === value} className={`fos-btn fos-btn-sm${preference === value ? ' is-active' : ''}`} onClick={(event) => setPreference(value, event)}>{label}</button>)}
          </div>
          <p className="mt-3 text-[12px] text-[var(--fos-text-4)]">只影响当前这台设备上的显示。</p>
        </div>
        {canOpsDistribution ? (
          <div className="border-t border-[var(--fos-border-soft)] pt-3">
            <Link
              href={{ pathname: '/ops/distribution' }}
              onClick={onClose}
              data-testid="account-modal-ops-distribution"
              className="fos-btn fos-btn-ghost w-full justify-between text-[var(--fos-text-2)]"
            >
              <span className="inline-flex items-center gap-2">
                <AppIcon name="badgeCheck" className="h-4 w-4 text-[var(--fos-primary-text)]" />
                分销运营审核
              </span>
              <AppIcon name="chevronRight" className="h-3.5 w-3.5 opacity-60" />
            </Link>
          </div>
        ) : null}
        <button type="button" onClick={onLogout} className="fos-btn fos-btn-danger w-full">
          <AppIcon name="logout" className="h-4 w-4" />退出当前账号
        </button>
      </div>
    </ModalShell>
  )
}

export function UpdatesToast({ onDone }: { onDone: () => void }) {
  useEffect(() => {
    const timer = window.setTimeout(onDone, 2200)
    return () => window.clearTimeout(timer)
  }, [onDone])
  return (
    <ViewportDialogLayer>
      <div className="fixed left-1/2 top-4 z-[70] -translate-x-1/2">
        <div className="flex items-center gap-2 rounded-[10px] border border-[color-mix(in_srgb,var(--fos-success)_30%,transparent)] bg-[var(--fos-bg-3)] px-4 py-2.5 text-[13px] text-[var(--fos-text-1)] shadow-[var(--fos-shadow-pop)]">
          <span className="flex h-4 w-4 items-center justify-center rounded-full bg-[var(--fos-success)] text-[#ffffff]"><AppIcon name="check" className="h-3 w-3" /></span>
          当前已是最新版本 <span className="text-[var(--fos-text-3)]">v{APP_VERSION}</span>
        </div>
      </div>
    </ViewportDialogLayer>
  )
}
