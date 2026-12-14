'use client'

import type { CSSProperties, ReactNode } from 'react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { signOut, useSession } from 'next-auth/react'
import { useLocale } from 'next-intl'
import { useSearchParams } from 'next/navigation'
import { Link, useRouter } from '@/i18n/navigation'
import { AppIcon, KeyRound, type AppIconName } from '@/components/ui/icons'
import { apiFetch } from '@/lib/api-fetch'
import { prefetchProjectDirectory, projectDirectoryScope } from './works/project-directory-prefetch'
import { hasAccountPermissions, isManagementRole } from '@/lib/account/permissions'
import {
  canAccessTeamWorkspaceManagement,
  canPersonalUseStudioWorkspace,
  hasOpsScope,
  isPersonalUserAccount,
  isPureB2bAdminAccount,
  isTeamMemberAccount,
} from '@/lib/account/hierarchy'
import { useScreencastCleanMode } from '@/lib/ui/screencast-mode'
import { assignmentAttentionCount } from './assignments-view-model'
import { useAccountBalance, type DailyBalanceUsage } from '@/hooks/common/useAccountBalance'
import { SupportGroupQrCard, type SupportGroupQrInfo } from '@/components/billing/SupportGroupQrCard'
import type { PointMode } from '@/lib/billing/point-mode'
import { FeedbackModal, AccountModal, UpdatesToast } from './FosShellModals'
import { NoriThemeToggle } from '@/components/theme/NoriThemeToggle'
import { FosCanvasShellContext } from './FosCanvasShellContext'
import { FosSidebarResizer } from './FosSidebarResizer'
import { useFosSidebarResize } from './useFosSidebarResize'
import { NoriBrandMark } from '@/components/brand/NoriBrandMark'
import { clearVideoPricingAnnouncementDismissal } from '@/lib/frameos/video-pricing-dismissal'

export type FosNavKey =
  | 'projects'
  | 'assignments'
  | 'screenwriter'
  | 'toolbox'
  | 'canvas'
  | 'interactive'
  | 'batchWorkflow'
  | 'assetHub'
  | 'billing'
  | 'invites'
  | 'partner'
  | 'ops'
  | 'accounts'
  | 'computeLedger'
  | 'records'
  | 'feedback'
  | 'updates'

export interface FosProjectNavigation {
  projectId: string
  projectName: string
  activeItem: 'workbench' | 'canvas' | 'batch'
  creationMode?: 'workflow' | 'canvas' | 'batch_workflow'
}

interface NavItem {
  key: FosNavKey
  label: string
  href: string
  icon: AppIconName
  badge?: string
}

const primaryNav: NavItem[] = [
  { key: 'projects', label: '我的项目', href: '/projects', icon: 'folder' },
  { key: 'assignments', label: '我的任务', href: '/my-assignments', icon: 'clipboardCheck' },
  { key: 'screenwriter', label: '编剧工作台', href: '/writer-workbench', icon: 'edit' },
  { key: 'toolbox', label: '工具箱', href: '/toolbox', icon: 'settingsHexMinor' },
  { key: 'canvas', label: '无限画布', href: '/canvas', icon: 'monitor' },
  { key: 'interactive', label: '影游画布', href: '/interactive', icon: 'film' },
  { key: 'batchWorkflow', label: '视频工作流', href: '/batch-workflow', icon: 'clapperboard', badge: 'NEW' },
  // Link to the canonical page directly. The legacy /asset-hub alias performs
  // a server redirect and briefly exposes the light document background.
  { key: 'assetHub', label: '资产库', href: '/workspace/asset-hub', icon: 'folderHeart' },
]

const secondaryNav: Array<{ key: 'records' | 'feedback' | 'updates'; label: string; icon: AppIconName }> = [
  { key: 'records', label: '服务记录', icon: 'receipt' },
  { key: 'feedback', label: '问题反馈', icon: 'infoCircle' },
  { key: 'updates', label: '检查更新', icon: 'refresh' },
]

const TEST_MODE = process.env.NEXT_PUBLIC_NORI_TEST_MODE === 'true'
const FOS_SIDEBAR_STORAGE_KEY = 'nori.fos.sidebarCollapsed'
const FOS_CANVAS_SIDEBAR_STORAGE_KEY = 'nori.fos.canvasSidebarCollapsed'
const FOS_WORKFLOW_SIDEBAR_STORAGE_KEY = 'nori.fos.workflowSidebarCollapsed'
const FOS_PROJECT_CREATION_MODE_PREFIX = 'nori.fos.projectCreationMode:'

type ProjectCreationModeValue = 'workflow' | 'canvas' | 'batch_workflow'
const projectCreationModeCache = new Map<string, ProjectCreationModeValue>()

export function rememberProjectCreationMode(
  projectId: string | null | undefined,
  mode: string | null | undefined,
): void {
  if (!projectId) return
  if (mode !== 'workflow' && mode !== 'canvas' && mode !== 'batch_workflow') return
  projectCreationModeCache.set(projectId, mode)
  if (typeof window === 'undefined') return
  try {
    window.sessionStorage.setItem(`${FOS_PROJECT_CREATION_MODE_PREFIX}${projectId}`, mode)
  } catch {
    // Session storage can be unavailable in private/restricted browser contexts.
  }
}

export function readRememberedProjectCreationMode(
  projectId: string | null | undefined,
): ProjectCreationModeValue | undefined {
  if (!projectId) return undefined
  const cached = projectCreationModeCache.get(projectId)
  if (cached) return cached
  if (typeof window === 'undefined') return undefined
  try {
    const stored = window.sessionStorage.getItem(`${FOS_PROJECT_CREATION_MODE_PREFIX}${projectId}`)
    if (stored === 'workflow' || stored === 'canvas' || stored === 'batch_workflow') {
      projectCreationModeCache.set(projectId, stored)
      return stored
    }
  } catch {
    // Session storage can be unavailable in private/restricted browser contexts.
  }
  return undefined
}

export function FosTitlebar({ title }: { title?: string }) {
  return (
    <div className="fos-titlebar" data-testid="fos-titlebar">
      {title ? <span className="fos-titlebar-title">{title}</span> : <span className="fos-titlebar-title">LanmiaoTV</span>}
      <button type="button" className="fos-titlebar-refresh" aria-label="刷新页面" title="刷新" onClick={() => window.location.reload()}>
        <AppIcon name="refresh" className="h-3.5 w-3.5" />
      </button>
    </div>
  )
}

function BalancePill({ points, dailyUsage, isMember, pointMode, creditAvailable }: {
  points: number
  dailyUsage: DailyBalanceUsage | null
  isMember: boolean
  pointMode: PointMode | null
  creditAvailable: boolean | null
}) {
  const [open, setOpen] = useState(false)
  const [supportQr, setSupportQr] = useState<SupportGroupQrInfo | null>(null)
  const qrLightboxOpenRef = useRef(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const unlimitedMember = isMember && pointMode === 'unlimited'
  const short = creditAvailable === false
  const display = (value: number) => Number.isInteger(value)
    ? String(value)
    : value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

  useEffect(() => {
    if (!open) return
    let active = true
    void apiFetch('/api/billing/support-qr', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { supportGroupQr?: SupportGroupQrInfo } | null) => {
        if (active && data?.supportGroupQr) {
          setSupportQr(data.supportGroupQr)
        }
      })
      .catch(() => {})
    const closeOutside = (event: PointerEvent) => {
      if (qrLightboxOpenRef.current) return
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const closeWithEscape = (event: KeyboardEvent) => {
      if (qrLightboxOpenRef.current) return
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('pointerdown', closeOutside)
    window.addEventListener('keydown', closeWithEscape)
    return () => {
      active = false
      window.removeEventListener('pointerdown', closeOutside)
      window.removeEventListener('keydown', closeWithEscape)
    }
  }, [open])

  return (
    <div ref={rootRef} className="relative">
      <button type="button" className="fos-credits" aria-label={`${unlimitedMember ? '我的积分（无限）' : '我的积分'} ${display(points)}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <span className="fos-cr-badge blue">◆</span>
        <span className="fos-cr-label">{unlimitedMember ? '我的积分（无限）' : '我的积分'}</span>
        <span className={short ? 'text-[var(--fos-danger-text)]' : ''}>{display(points)}</span>
      </button>
      {open ? (
        <div className="fos-balance-pop" role="menu">
          <h3>积分账户</h3>
          <div className="fos-bp-cards is-single">
            <div className="fos-bp-card">
              <div className="fos-bp-card-label">可用积分</div>
              <div className={`fos-bp-card-value${short ? ' text-[var(--fos-danger-text)]' : ''}`}>{display(points)}</div>
              <div className="fos-bp-card-desc">¥1 = 100 积分 · {isMember
                ? unlimitedMember
                  ? '无限积分：自己的积分不够时，自动从管理账号补足'
                  : '积分由管理账号分配，不足时请联系管理账号'
                : '积分不足会停止全部生成服务'}</div>
            </div>
          </div>
          {dailyUsage?.limitPoints != null ? (
            <div className="fos-bp-cards is-single">
              <div className="fos-bp-card">
                <div className="fos-bp-card-label">今日用量（管理账号设置）</div>
                <div className={`fos-bp-card-value${dailyUsage.exceeded ? ' text-[var(--fos-danger-text)]' : ''}`}>
                  {display(dailyUsage.usedPoints)} / {display(dailyUsage.limitPoints)}
                </div>
                <div className="fos-bp-card-desc">
                  {dailyUsage.exceeded
                    ? dailyUsage.limitPoints === 0
                      ? '管理账号已禁止生成，请联系管理账号调整为正数或 unlimited'
                      : '今日额度已用尽，明天 00:00 重置后可继续生成'
                    : `今日还剩 ${display(dailyUsage.remainingPoints ?? 0)} 积分 · 每天 00:00 重置`}
                </div>
              </div>
            </div>
          ) : null}
          <div className="fos-bp-actions flex gap-2">
            <Link href={{ pathname: '/service-records' }} role="menuitem" className="fos-btn fos-btn-ghost fos-btn-sm flex-1" onClick={() => setOpen(false)}>查看明细</Link>
            <Link href={{ pathname: '/billing' }} role="menuitem" className="fos-btn fos-btn-primary fos-btn-sm flex-1" onClick={() => setOpen(false)}>
              算力充值
            </Link>
          </div>
          <SupportGroupQrCard
            qr={supportQr}
            variant="popover"
            onLightboxChange={(isOpen) => {
              qrLightboxOpenRef.current = isOpen
            }}
          />
        </div>
      ) : null}
    </div>
  )
}

function WorkspaceLogo() {
  return (
    <Link href={{ pathname: '/projects' }} className="fos-logo" aria-label="LanMiaoTV 我的项目">
      <NoriBrandMark size={25} className="fos-logo-mark" />
      <span className="fos-logo-text"><span className="a">LanMiao</span><span className="b">TV</span></span>
    </Link>
  )
}

function WorkspaceNavHeader({ collapsed, onToggle, projectNavigation }: {
  collapsed: boolean
  onToggle: () => void
  projectNavigation?: FosProjectNavigation
}) {
  return (
    <div className="fos-sidebar-header">
        <button
          type="button"
          className="fos-collapse-btn"
          title={collapsed
            ? (projectNavigation ? '展开导航与当前作品菜单（⌘/Ctrl+B）' : '展开菜单（⌘/Ctrl+B）')
            : '收起菜单（⌘/Ctrl+B）'}
          aria-label={collapsed ? '展开侧边菜单' : '收起侧边菜单'}
          aria-controls="fos-sidebar-sections"
          aria-expanded={!collapsed}
          data-testid="fos-sidebar-toggle"
          onClick={onToggle}
        >
          <AppIcon name={collapsed ? 'chevronRight' : 'chevronLeft'} className="h-4 w-4" />
        </button>
      <WorkspaceLogo />
    </div>
  )
}

export function FosHeader({ canvasMode = false, navigation }: { canvasMode?: boolean; navigation?: ReactNode }) {
  const { data: session } = useSession()
  const { points, dailyUsage, isMember, pointMode, creditAvailable, inviteIssuerEnabled } = useAccountBalance()
  const [screencastCleanMode, setScreencastCleanMode] = useScreencastCleanMode()
  const role = session?.user?.role
  const actionsRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!canvasMode) return
    const actions = actionsRef.current
    const app = actions?.closest('.fos-app')
    if (!actions || !(app instanceof HTMLElement)) return
    const syncWidth = () => app.style.setProperty('--fos-header-actions-width', `${actions.offsetWidth}px`)
    syncWidth()
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncWidth) : null
    observer?.observe(actions)
    return () => {
      observer?.disconnect()
      app.style.removeProperty('--fos-header-actions-width')
    }
  }, [canvasMode])
  const isPersonalUser = isPersonalUserAccount(session?.user)
  const isPureB2b = isPureB2bAdminAccount(session?.user)
  const isMemberUser = isTeamMemberAccount(session?.user)
  const showSelfServeBilling = Boolean(session?.user) && role !== 'super_admin'
  const isInviteIssuer = Boolean(inviteIssuerEnabled) && !isMemberUser && role !== 'super_admin'
  const roleLabel = role === 'super_admin'
    ? '平台 Admin'
    : isPersonalUser
      ? '个人空间'
      : isPureB2b
        ? '团队工作区'
        : session?.user?.projectLeader
          ? '项目组长'
          : '团队成员'
  return (
    <div className="fos-header">
      {!canvasMode && (navigation ?? <WorkspaceLogo />)}
      <div ref={actionsRef} className={`fos-header-actions flex items-center${canvasMode ? '' : ' gap-4'}`}>
        {!canvasMode && session ? (
          <>
            <span className="hidden items-center gap-1.5 rounded-full border border-[var(--fos-border-mid)] bg-[var(--fos-fill-soft)] px-3 py-1 text-[10px] text-[var(--fos-text-3)] lg:inline-flex">
              <span>{roleLabel}</span>
              {(isPersonalUser || isInviteIssuer) && screencastCleanMode ? (
                <button
                  type="button"
                  onClick={() => setScreencastCleanMode(false)}
                  title="教学录屏纯净模式已开启，点击退出并恢复发码入口"
                  aria-label="退出教学录屏纯净模式"
                  data-testid="screencast-exit-dot"
                  className="ml-1 inline-flex items-center gap-1 rounded-full bg-[var(--fos-warning-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--fos-warning)] transition hover:brightness-95"
                >
                  <span>录屏模式 · 退出</span>
                </button>
              ) : null}
            </span>
            {isInviteIssuer && !screencastCleanMode ? (
              <Link
                href={{ pathname: '/invites' }}
                data-testid="fos-header-invites"
                className="inline-flex items-center gap-1.5 rounded-full border border-[color-mix(in_srgb,var(--fos-warning)_35%,transparent)] bg-[var(--fos-warning-soft)] px-3 py-1 text-[11px] font-semibold text-[var(--fos-warning)] transition-colors hover:brightness-95"
              >
                <KeyRound className="h-3 w-3" aria-hidden="true" />
                <span>发码中心</span>
              </Link>
            ) : null}
            {showSelfServeBilling ? (
              <Link
                href={{ pathname: '/billing' }}
                className="hidden items-center gap-1.5 rounded-full border border-[var(--fos-primary-border)] bg-[var(--fos-primary-soft)] px-3 py-1 text-[11px] font-semibold text-[var(--fos-primary-text)] transition-colors hover:brightness-110 sm:inline-flex"
              >
                <AppIcon name="diamond" className="h-3 w-3" />
                <span>算力充值</span>
              </Link>
            ) : null}
          </>
        ) : null}
        <NoriThemeToggle />
        <BalancePill
          points={points}
          dailyUsage={dailyUsage}
          isMember={isMember}
          pointMode={pointMode}
          creditAvailable={creditAvailable}
        />
      </div>
    </div>
  )
}

function NavLink({ item, active, count }: { item: NavItem; active: boolean; count?: number }) {
  const attention = typeof count === 'number' && count > 0 ? count : 0
  return (
    <Link href={{ pathname: item.href }} className={`fos-nav-item${active ? ' active' : ''}`} data-nav={item.key} aria-current={active ? 'page' : undefined}>
      <span className="fos-nav-icon"><AppIcon name={item.icon} /></span>
      <span className="min-w-0 truncate">
        {item.label}
        {item.badge ? <span className="badge-new">{item.badge}</span> : null}
      </span>
      {attention > 0 ? (
        <span className="fos-nav-count" data-testid={item.key === 'assignments' ? 'assignment-nav-count' : undefined} aria-label={`${attention} 条待处理任务`}>
          {attention > 99 ? '99+' : attention}
        </span>
      ) : null}
    </Link>
  )
}

function useAssignmentAttention(enabled: boolean) {
  const { data: session } = useSession()
  const [count, setCount] = useState(0)

  useEffect(() => {
    if (!enabled || !session?.user?.id) {
      setCount(0)
      return
    }
    let cancelled = false
    const load = async () => {
      try {
        const response = await apiFetch('/api/collaboration/assignments/counts', { cache: 'no-store' })
        if (!response.ok) return
        const payload = await response.json() as { data?: { counts?: { todo?: unknown; pendingReview?: unknown } }; counts?: { todo?: unknown; pendingReview?: unknown } }
        const counts = payload.data?.counts ?? payload.counts
        const next = assignmentAttentionCount({
          todo: Number(counts?.todo) || 0,
          pendingReview: Number(counts?.pendingReview) || 0,
        })
        if (!cancelled) setCount(next)
      } catch {
        // Keep the last visible count during a transient network failure.
      }
    }
    void load()
    const timer = window.setInterval(() => void load(), 15_000)
    const refresh = () => {
      if (document.visibilityState === 'visible') void load()
    }
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [enabled, session?.user?.id])

  return count
}

function Sidebar({
  activeKey,
  projectNavigation,
  collapsed,
  canvasMode,
  onToggle,
  resizeHandle,
}: {
  activeKey: FosNavKey
  projectNavigation?: FosProjectNavigation
  collapsed: boolean
  canvasMode: boolean
  onToggle: () => void
  resizeHandle: ReactNode
}) {
  const { data: session, update: updateSession } = useSession()
  const { inviteIssuerEnabled } = useAccountBalance()
  const locale = useLocale()
  const account = session?.user?.name || session?.user?.email?.split('@')[0] || (TEST_MODE ? '测试账号' : '当前账号')
  const isPersonalUser = isPersonalUserAccount(session?.user)
  const isPureB2bAdmin = session?.user?.role === 'admin' && isPureB2bAdminAccount(session?.user)
  const isStudioPersonal = canPersonalUseStudioWorkspace(session?.user)
  const canOpsDistribution = hasOpsScope(session?.user, 'distribution_ops')
  const isPersonalMode = isPersonalUser && !isStudioPersonal
  const membershipTier = session?.user?.membershipTier || 'free'
  const [screencastCleanMode, setScreencastCleanMode] = useScreencastCleanMode()
  const [studioSpaceView, setStudioSpaceView] = useState<'personal' | 'studio'>('personal')
  const [isEnrolledDealer, setIsEnrolledDealer] = useState(false)

  useEffect(() => {
    if (!isStudioPersonal) return
    try {
      const stored = window.localStorage.getItem('lm_space_view')
      if (stored === 'studio' || stored === 'personal') setStudioSpaceView(stored)
    } catch {
      // ignore
    }
  }, [isStudioPersonal])

  const switchStudioSpaceView = (next: 'personal' | 'studio') => {
    setStudioSpaceView(next)
    try {
      window.localStorage.setItem('lm_space_view', next)
    } catch {
      // ignore
    }
  }

  useEffect(() => {
    if (!isPersonalUser || !session?.user?.id) {
      setIsEnrolledDealer(false)
      return
    }
    let active = true
    void apiFetch('/api/partner/profile', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((payload: { enrolled?: boolean } | null) => {
        if (active) setIsEnrolledDealer(Boolean(payload?.enrolled))
      })
      .catch(() => {})
    return () => { active = false }
  }, [isPersonalUser, session?.user?.id])

  const inPersonalExperienceView = isPersonalUser && (!isStudioPersonal || studioSpaceView === 'personal')
  const inStudioTeamView = isStudioPersonal && studioSpaceView === 'studio'
  const showTeamManagementNav = isPureB2bAdmin || inStudioTeamView
  const showSelfServeBillingNav = Boolean(session?.user)
  const isInviteIssuer =
    Boolean(inviteIssuerEnabled)
    && !isTeamMemberAccount(session?.user)
    && session?.user?.role !== 'super_admin'
  const showInvitesNav = isInviteIssuer && !screencastCleanMode

  const roleLabel = isManagementRole(session?.user?.role)
    ? session?.user?.role === 'super_admin'
      ? '平台 Admin'
      : isPureB2bAdmin ? '团队工作区' : '个人空间'
    : isPersonalUser
      ? (inStudioTeamView ? '我的工作室' : '个人空间')
      : session?.user?.projectLeader ? '项目组长' : '团队成员'
  const canUseToolbox = hasAccountPermissions(session?.user || {}, ['toolboxUse'])
  const canUseCanvas = hasAccountPermissions(session?.user || {}, ['canvasWrite'])
  const canUseWriterWorkbench = hasAccountPermissions(session?.user || {}, ['scriptWrite'])
  const hideAssignments = isPersonalMode || inPersonalExperienceView
  const assignmentAttention = useAssignmentAttention(!collapsed && !hideAssignments)
  const visiblePrimaryNav = primaryNav.filter((item) => (
    (item.key !== 'assignments' || !hideAssignments)
    && (item.key !== 'toolbox' || canUseToolbox)
    && ((item.key !== 'canvas' && item.key !== 'interactive') || canUseCanvas)
    && (item.key !== 'interactive' || !session?.user?.contentRestrictions?.includes('story-canvas'))
    && (item.key !== 'assetHub' || !session?.user?.contentRestrictions?.includes('asset-library'))
    && (item.key !== 'screenwriter' || canUseWriterWorkbench)
  ))
  const params = useSearchParams()
  const initialPanel = ((): 'feedback' | 'account' | null => {
    const p = params?.get('panel')
    return p === 'feedback' || p === 'account' ? p : null
  })()
  const [modal, setModal] = useState<'feedback' | 'account' | null>(initialPanel)
  const [toast, setToast] = useState(false)

  useEffect(() => {
    if (!collapsed) return
    setModal(null)
    setToast(false)
  }, [collapsed])

  const onFooter = (key: 'feedback' | 'updates') => {
    if (key === 'updates') { setToast(true); return }
    setModal(key)
  }

  const handleSignOut = () => {
    clearVideoPricingAnnouncementDismissal()
    void signOut({ callbackUrl: `/${locale}/auth/signin` })
  }

  return (
    <aside
      className={`fos-sidebar${collapsed ? ' is-collapsed' : ''}`}
      aria-label="主导航侧栏"
      data-collapsed={collapsed ? 'true' : 'false'}
      data-testid="fos-sidebar"
      onPointerOver={(event) => {
        if (!canvasMode || collapsed || !(event.target instanceof Element)) return
        const link = event.target.closest('a[data-nav="projects"]')
        if (!link || (event.relatedTarget instanceof Node && link.contains(event.relatedTarget))) return
        prefetchProjectDirectory(projectDirectoryScope(session?.user))
      }}
    >
      {canvasMode && !collapsed && <WorkspaceNavHeader collapsed={collapsed} onToggle={onToggle} projectNavigation={projectNavigation} />}
      <div id="fos-sidebar-sections" className="fos-sidebar-sections" hidden={collapsed}>
        {isStudioPersonal ? (
          <div className="px-3 pb-2 pt-1" data-testid="studio-space-switcher">
            <div className="grid grid-cols-2 rounded-lg border border-[var(--fos-border-soft)] bg-[var(--fos-fill-soft)] p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => switchStudioSpaceView('personal')}
                className={`rounded-md py-1 font-medium transition ${inPersonalExperienceView ? 'bg-[var(--fos-bg-3)] text-[var(--fos-text-1)] shadow-[var(--fos-shadow-card)]' : 'text-[var(--fos-text-3)] hover:text-[var(--fos-text-1)]'}`}
              >
                个人空间
              </button>
              <button
                type="button"
                onClick={() => switchStudioSpaceView('studio')}
                className={`rounded-md py-1 font-medium transition ${inStudioTeamView ? 'bg-[var(--fos-bg-3)] text-[var(--fos-text-1)] shadow-[var(--fos-shadow-card)]' : 'text-[var(--fos-text-3)] hover:text-[var(--fos-text-1)]'}`}
              >
                我的工作室
              </button>
            </div>
          </div>
        ) : null}
        <nav className="fos-nav">
          {visiblePrimaryNav.map((item) => (
            <NavLink
              key={item.key}
              item={item}
              active={item.key === activeKey && !projectNavigation}
              count={item.key === 'assignments' ? assignmentAttention : undefined}
            />
          ))}
          {projectNavigation ? (() => {
            const effectiveCreationMode = projectNavigation.creationMode
              ?? readRememberedProjectCreationMode(projectNavigation.projectId)
            const isBatchWorkflowProject = effectiveCreationMode === 'batch_workflow' || projectNavigation.activeItem === 'batch'
            return (
              <section className="fos-project-nav" aria-label="当前作品导航">
                <div className="fos-project-nav-heading">
                  <span>当前作品</span>
                  <strong title={projectNavigation.projectName}>{projectNavigation.projectName}</strong>
                </div>
                {isBatchWorkflowProject ? (
                  <Link
                    href={{ pathname: `/workflow/${projectNavigation.projectId}/batch` }}
                    className={`fos-nav-item${projectNavigation.activeItem === 'batch' ? ' active' : ''}`}
                    data-testid="project-batch-nav"
                    data-nav="batch"
                  >
                    <span className="fos-nav-icon"><AppIcon name="sparkles" /></span>
                    <span className="min-w-0 truncate">视频工作流</span>
                  </Link>
                ) : (
                  <Link
                    href={{ pathname: `/workflow/${projectNavigation.projectId}/workbench-premium2` }}
                    className={`fos-nav-item${projectNavigation.activeItem === 'workbench' ? ' active' : ''}`}
                    data-testid="project-workbench-nav"
                    data-nav="workbench"
                  >
                    <span className="fos-nav-icon"><AppIcon name="folderOpen" /></span>
                    <span className="min-w-0 truncate">作品工作台</span>
                  </Link>
                )}
                {canUseCanvas ? (
                  <Link
                    href={{ pathname: `/workflow/${projectNavigation.projectId}/workbench-premium2/canvas` }}
                    className={`fos-nav-item fos-project-canvas-link${projectNavigation.activeItem === 'canvas' ? ' active' : ''}`}
                    aria-current={projectNavigation.activeItem === 'canvas' ? 'page' : undefined}
                    data-testid="project-canvas-nav"
                    data-nav="canvas"
                  >
                    <span className="fos-nav-icon"><AppIcon name="clapperboard" /></span>
                    <span className="min-w-0 truncate">无限画布</span>
                  </Link>
                ) : null}
              </section>
            )
          })() : null}
        </nav>
        <div className="fos-sidebar-footer">
          {showSelfServeBillingNav ? (
            <Link
              href={{ pathname: '/billing' }}
              className={`fos-nav-item${activeKey === 'billing' ? ' active' : ''}`}
              data-testid="fos-nav-billing"
            >
              <AppIcon name="diamond" className="h-4 w-4 shrink-0 text-[var(--fos-primary-text)]" />
              <span className="min-w-0 truncate font-medium">算力充值</span>
              <span className="badge-new">1:100</span>
            </Link>
          ) : null}
          {showInvitesNav ? (
            <Link
              href={{ pathname: '/invites' }}
              className={`fos-nav-item${activeKey === 'invites' ? ' active' : ''}`}
              data-testid="fos-nav-invites"
            >
              <KeyRound className="h-4 w-4 shrink-0 text-[var(--fos-warning)]" aria-hidden="true" />
              <span className="min-w-0 truncate">我的邀请码</span>
            </Link>
          ) : null}
          {isPureB2bAdmin ? (
            <Link
              href={{ pathname: '/batch-workflow', query: { studio: 'skills' } }}
              className="fos-nav-item"
              data-testid="fos-nav-prompt-studio"
              onClick={(event) => {
                if (
                  typeof window !== 'undefined'
                  && /\/(?:batch-workflow|workflow\/[^/]+\/batch)(?:\/|$)/.test(window.location.pathname)
                ) {
                  event.preventDefault()
                  window.dispatchEvent(new CustomEvent('nori:open-skill-studio'))
                }
              }}
            >
              <AppIcon name="sparkles" className="h-4 w-4 shrink-0" />
              <span className="min-w-0 truncate">提示词工作室</span>
            </Link>
          ) : null}
          {showTeamManagementNav ? (
            <Link href={{ pathname: '/account-management' }} className={`fos-nav-item${activeKey === 'accounts' ? ' active' : ''}`}>
              <AppIcon name="userRoundCog" className="h-4 w-4 shrink-0" />
              <span className="min-w-0 truncate">团队管理</span>
            </Link>
          ) : null}
          {!isPureB2bAdmin ? (
            <Link href={{ pathname: '/compute-ledger' }} className={`fos-nav-item${activeKey === 'computeLedger' ? ' active' : ''}`}>
              <AppIcon name="coins" className="h-4 w-4 shrink-0" />
              <span className="min-w-0 truncate">我的算力</span>
            </Link>
          ) : null}
          {secondaryNav.map((item) => (
            item.key === 'records' ? (
              <Link key={item.key} href={{ pathname: '/service-records' }} className={`fos-nav-item${activeKey === 'records' ? ' active' : ''}`}>
                <AppIcon name={item.icon} className="h-4 w-4 shrink-0" />
                <span className="min-w-0 truncate">{item.label}</span>
              </Link>
            ) : (
              <button key={item.key} type="button" className="fos-nav-item" onClick={() => onFooter(item.key === 'feedback' ? 'feedback' : 'updates')}>
                <AppIcon name={item.icon} className="h-4 w-4 shrink-0" />
                <span className="min-w-0 truncate">{item.label}</span>
              </button>
            )
          ))}
          <div className="fos-user-card">
            <button type="button" className="flex min-w-0 flex-1 items-center gap-2.5 text-left" onClick={() => setModal('account')}>
              <span className="fos-user-avatar"><AppIcon name="user" className="h-4 w-4" /></span>
              <span className="fos-user-meta">
                <span className="fos-user-name">{account}</span>
                <span className="fos-user-role">{roleLabel}</span>
              </span>
            </button>
            <button type="button" className="fos-user-logout" title="退出登录" aria-label="退出登录" onClick={handleSignOut}>
              <AppIcon name="logout" className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>

      {!collapsed && modal === 'feedback' ? <FeedbackModal onClose={() => setModal(null)} /> : null}
      {!collapsed && modal === 'account' ? (
        <AccountModal
          account={account}
          membershipTier={membershipTier}
          workspaceMode={isPersonalUser ? 'personal' : 'team'}
          showSelfServeBilling={showSelfServeBillingNav}
          isEnrolledDealer={isEnrolledDealer}
          isInviteIssuer={isInviteIssuer}
          screencastCleanMode={screencastCleanMode}
          onToggleScreencastCleanMode={setScreencastCleanMode}
          canOpsDistribution={canOpsDistribution}
          canEditUsername={isPersonalUser}
          onUsernameUpdated={async (nextName) => { await updateSession?.({ name: nextName }) }}
          phoneMasked={session?.user?.phoneMasked || null}
          inviteCode={isPersonalUser ? (session?.user?.inviteCode || null) : null}
          onLogout={handleSignOut}
          onClose={() => setModal(null)}
        />
      ) : null}
      {!collapsed && toast ? <UpdatesToast onDone={() => setToast(false)} /> : null}
      {resizeHandle}
    </aside>
  )
}

export function FosShell({
  activeKey,
  children,
  hideSidebar = false,
  canvasShell = false,
  titlebarTitle,
  header,
  projectNavigation,
}: {
  activeKey: FosNavKey
  children: ReactNode
  hideSidebar?: boolean
  canvasShell?: boolean
  titlebarTitle?: string
  header?: ReactNode
  projectNavigation?: FosProjectNavigation
}) {
  const { data: session, status } = useSession()
  const router = useRouter()
  const locale = useLocale()
  const isWorkflowStudio = !canvasShell && activeKey === 'batchWorkflow'
  const [sidebarCollapsed, setSidebarCollapsed] = useState(canvasShell || isWorkflowStudio)
  const { sidebarWidth, sidebarResizing, beginSidebarResize, resetSidebarWidth } = useFosSidebarResize()

  useEffect(() => {
    if (!projectNavigation?.projectId) return
    const inferredMode = projectNavigation.creationMode
      ?? (projectNavigation.activeItem === 'batch' ? 'batch_workflow' : undefined)
    if (inferredMode) {
      rememberProjectCreationMode(projectNavigation.projectId, inferredMode)
    }
  }, [projectNavigation?.activeItem, projectNavigation?.creationMode, projectNavigation?.projectId])

  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((current) => {
      const next = !current
      try {
        const storageKey = canvasShell
          ? FOS_CANVAS_SIDEBAR_STORAGE_KEY
          : isWorkflowStudio
            ? FOS_WORKFLOW_SIDEBAR_STORAGE_KEY
            : FOS_SIDEBAR_STORAGE_KEY
        window.localStorage.setItem(storageKey, next ? 'true' : 'false')
      } catch {
        // Storage can be unavailable in private/restricted browser contexts.
      }
      return next
    })
  }, [canvasShell, isWorkflowStudio])

  useLayoutEffect(() => {
    if (hideSidebar) return
    const narrowViewport = window.matchMedia('(max-width: 760px)')
    const compactWorkflowViewport = window.matchMedia('(max-width: 1480px)')
    const restoreSidebar = () => {
      // A desktop "expanded" preference must not squeeze the project/work
      // hierarchy into a narrow strip on a small display.
      if (narrowViewport.matches) {
        setSidebarCollapsed(true)
        return
      }
      try {
        if (canvasShell) {
          const stored = window.localStorage.getItem(FOS_CANVAS_SIDEBAR_STORAGE_KEY)
          setSidebarCollapsed(stored === null ? true : stored === 'true')
        } else if (isWorkflowStudio) {
          const stored = window.localStorage.getItem(FOS_WORKFLOW_SIDEBAR_STORAGE_KEY)
          setSidebarCollapsed(stored === null ? compactWorkflowViewport.matches : stored === 'true')
        } else {
          const stored = window.localStorage.getItem(FOS_SIDEBAR_STORAGE_KEY)
          setSidebarCollapsed(stored === 'true')
        }
      } catch {
        setSidebarCollapsed(canvasShell || (isWorkflowStudio && compactWorkflowViewport.matches))
      }
    }
    restoreSidebar()
    narrowViewport.addEventListener('change', restoreSidebar)
    compactWorkflowViewport.addEventListener('change', restoreSidebar)
    return () => {
      narrowViewport.removeEventListener('change', restoreSidebar)
      compactWorkflowViewport.removeEventListener('change', restoreSidebar)
    }
  }, [canvasShell, hideSidebar, isWorkflowStudio])

  useEffect(() => {
    if (hideSidebar) return
    const handleShortcut = (event: KeyboardEvent) => {
      if (event.repeat || event.altKey || event.shiftKey || (!event.metaKey && !event.ctrlKey) || event.key.toLowerCase() !== 'b') return
      const target = event.target
      if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select'))) return
      event.preventDefault()
      toggleSidebar()
    }
    window.addEventListener('keydown', handleShortcut)
    return () => window.removeEventListener('keydown', handleShortcut)
  }, [hideSidebar, toggleSidebar])

  useEffect(() => {
    if (status === 'loading' || session || TEST_MODE) return
    router.replace({ pathname: '/auth/signin' })
  }, [router, session, status])

  useEffect(() => {
    if (status !== 'authenticated' || session?.user?.role !== 'super_admin') return
    router.replace({ pathname: '/admin/accounts' })
  }, [router, session?.user?.role, status])

  useEffect(() => {
    if (!session?.user?.status || session.user.status === 'active') return
    clearVideoPricingAnnouncementDismissal()
    void signOut({ callbackUrl: `/${locale}/auth/signin` })
  }, [locale, session])

  const canvasShellState = useMemo(() => ({
    enabled: canvasShell,
    sidebarCollapsed,
    toggleSidebar,
  }), [canvasShell, sidebarCollapsed, toggleSidebar])

  if (status === 'loading' || (!session && !TEST_MODE) || session?.user?.role === 'super_admin') {
    return <div className="fos-app"><div className="fos-loading">正在验证账号…</div></div>
  }

  const canAccess = TEST_MODE || activeKey !== 'accounts' || canAccessTeamWorkspaceManagement(session?.user)
  if (!canAccess) {
    return (
      <div className="fos-app flex items-center justify-center">
        <div className="max-w-md rounded-[12px] border border-[var(--fos-border-mid)] bg-[var(--fos-bg-2)] p-8 text-center shadow-[var(--fos-shadow-card)]">
          <AppIcon name="lock" className="mx-auto h-7 w-7 text-[var(--fos-text-4)]" />
          <h1 className="mt-4 text-[16px] font-bold text-[var(--fos-text-1)]">没有访问权限</h1>
          <p className="mt-2 text-[12px] leading-6 text-[var(--fos-text-3)]">仅管理账号可以进入团队管理。</p>
        </div>
      </div>
    )
  }

  return (
    <FosCanvasShellContext.Provider value={canvasShellState}>
      <div
        data-workspace-page={activeKey}
        className={`fos-app fos-workspace-shell${canvasShell ? ` is-canvas-shell ${sidebarCollapsed ? 'is-sidebar-collapsed' : 'is-sidebar-expanded'}` : ''}${sidebarResizing ? ' is-sidebar-resizing' : ''}`}
        style={{ '--fos-sidebar-width': `${sidebarWidth}px` } as CSSProperties}
      >
        <FosTitlebar title={titlebarTitle} />
        <FosHeader canvasMode={canvasShell} navigation={hideSidebar || canvasShell ? undefined : (
          <WorkspaceNavHeader collapsed={sidebarCollapsed} onToggle={toggleSidebar} projectNavigation={projectNavigation} />
        )} />
        <div className="fos-content">
          {hideSidebar ? null : (
            <Sidebar
              activeKey={activeKey}
              projectNavigation={projectNavigation}
              collapsed={sidebarCollapsed}
              canvasMode={canvasShell}
              onToggle={toggleSidebar}
              resizeHandle={<FosSidebarResizer collapsed={sidebarCollapsed} resizing={sidebarResizing} onPointerDown={beginSidebarResize} onDoubleClick={resetSidebarWidth} />}
            />
          )}
          <main className="fos-main">
            {header}
            {session?.user?.workspaceMode === 'personal' && (activeKey === 'accounts' || activeKey === 'assignments') ? (
              <div className="fos-scroll px-6 py-10">
                <div className="mx-auto max-w-[600px] rounded-[16px] border border-[var(--fos-border-strong)] bg-[var(--fos-bg-2)] p-8 text-center shadow-xl">
                  <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-[14px] bg-[var(--fos-primary-soft)] text-[var(--fos-primary-text)]">
                    <AppIcon name="usersRound" className="h-6 w-6" />
                  </div>
                  <h2 className="text-[20px] font-bold text-[var(--fos-text-1)]">升级 Studio 团队版解锁多人协作</h2>
                  <p className="mt-2 text-[13px] leading-relaxed text-[var(--fos-text-3)]">
                    当前为个人创作空间，不支持成员席位或任务派单。开通 Studio 工作室团队版（¥999/月）立即包含 5 个协作者席位，您现有的全部作品、资产和积分将原地无损保留。
                  </p>
                  <div className="mt-6 flex flex-wrap justify-center gap-3">
                    <Link href={{ pathname: '/billing', query: { highlight: 'studio' } }} className="fos-btn fos-btn-primary">
                      <AppIcon name="diamond" className="h-4 w-4" />升级 Studio 团队版（含 5 席位）
                    </Link>
                    <Link href={{ pathname: '/works' }} className="fos-btn fos-btn-ghost">
                      返回我的作品
                    </Link>
                  </div>
                </div>
              </div>
            ) : children}
          </main>
        </div>
      </div>
    </FosCanvasShellContext.Provider>
  )
}
