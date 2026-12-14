'use client'

import type { ReactNode } from 'react'
import { signOut, useSession } from 'next-auth/react'
import { useLocale } from 'next-intl'
import { Link } from '@/i18n/navigation'
import { AppIcon, ShieldCheck, type AppIconName } from '@/components/ui/icons'
import { NoriBrandMark } from '@/components/brand/NoriBrandMark'
import { NoriThemeToggle } from '@/components/theme/NoriThemeToggle'
import { statTileStyle } from '@/components/workspace/stat-tile-hue'
import './admin-console.css'

export type AdminNavKey = 'services' | 'models' | 'customer-models' | 'accounts' | 'usage' | 'payments' | 'mp-review' | 'mp-ops' | 'mp-stats'

interface NavItem {
  key: AdminNavKey
  href: string
  label: string
  caption: string
  icon: AppIconName
  group: 'compute' | 'finance' | 'mp'
}

const NAV: NavItem[] = [
  { key: 'services', href: 'services', label: '模型供应商', caption: 'API 密钥、采购折扣与健康', icon: 'unplug', group: 'compute' },
  { key: 'models', href: 'models', label: '对外模型与定价', caption: '全站路由、倍率与 OpenLux 报价', icon: 'cpu', group: 'compute' },
  { key: 'customer-models', href: 'customer-models', label: '单客例外与白名单', caption: '大客定制通道与内部调试', icon: 'userRoundCog', group: 'compute' },
  { key: 'accounts', href: 'accounts', label: '账号与积分', caption: '客户主账号、个人号与算力充值', icon: 'usersRound', group: 'finance' },
  { key: 'payments', href: 'payments', label: '支付与订单', caption: '支付宝/微信热配置与充值流水', icon: 'diamond', group: 'finance' },
  { key: 'usage', href: 'usage', label: '存储与成本对账', caption: 'TOS 存储与上游真实成本', icon: 'chart', group: 'finance' },
  { key: 'mp-review', href: 'mp-review', label: '内容审核', caption: '小程序作品版本审核', icon: 'clipboardCheckSolid', group: 'mp' },
  { key: 'mp-ops', href: 'mp-ops', label: '内容运营', caption: '推荐位、专题、渠道、举报', icon: 'sparkles', group: 'mp' },
  { key: 'mp-stats', href: 'mp-stats', label: '小程序数据', caption: '用户、游玩与渠道', icon: 'statsBarGradient', group: 'mp' },
]

const NAV_GROUPS: Array<{ key: 'compute' | 'finance' | 'mp'; label: string }> = [
  { key: 'compute', label: '模型与算力' },
  { key: 'finance', label: '用户与财务' },
  { key: 'mp', label: '小程序中心' },
]

const COMPUTE_PIPELINE_STEPS: Array<{ key: 'services' | 'models' | 'customer-models'; step: string; title: string; hint: string }> = [
  { key: 'services', step: '01', title: '模型供应商', hint: '配 API 密钥 & 视频采购折扣 / OpenLux 分组策略' },
  { key: 'models', step: '02', title: '对外模型与定价', hint: '全站渠道开关、对客名称、1.0x+ 供应倍率与今日报价' },
  { key: 'customer-models', step: '03', title: '单客例外与白名单', hint: '极少数大客专属通道 & 内部直连调试白名单' },
]

const SIDEBAR_NOTES: Record<AdminNavKey, { icon: AppIconName; tone?: 'warn'; text: string }> = {
  services: {
    icon: 'alert',
    tone: 'warn',
    text: '第一步：配置供应商 API Key、视频采购折扣（相对官方价）与 OpenLux 取价策略，保存后立即热加载。',
  },
  models: {
    icon: 'alert',
    tone: 'warn',
    text: '第二步（唯一真相表）：统一决定全站上架模型、底层供应商、对外倍率/固定价与默认推荐，保存后秒级生效。',
  },
  'customer-models': {
    icon: 'infoCircle',
    text: '第三步（按需配置）：仅填写需要偏离全站标准的少数大客例外，或添加内部直连调试白名单账号。',
  },
  accounts: {
    icon: 'infoCircle',
    text: '统一管理企业主账号与个人用户积分额度、开白状态及文本/图/视频消耗明细。',
  },
  usage: {
    icon: 'infoCircle',
    text: '可检测 TOS 素材存储连通性，并按服务商与模型维度核对上游调用用量及真实成本。',
  },
  payments: {
    icon: 'alert',
    tone: 'warn',
    text: '支付私钥以 AES-256-GCM 加密落库，保存后通过 Redis 秒级热重载；留空或保留掩码不会覆盖已存密钥。',
  },
  'mp-review': {
    icon: 'infoCircle',
    text: '通过或驳回都会记录审核人与时间；驳回原因对创作者可见。',
  },
  'mp-ops': {
    icon: 'infoCircle',
    text: '推荐位与专题只在生效时间内展示；封禁立即对观众生效。',
  },
  'mp-stats': {
    icon: 'infoCircle',
    text: '数据每 10 分钟聚合一次，按北京时间统计。',
  },
}

export function AdminBrand() {
  return (
    <div className="nori-admin-brand">
      <NoriBrandMark className="fos-logo-mark" />
      <span className="fos-logo-text"><span className="a">LanMiao</span><span className="b">TV</span></span>
      <span className="nori-admin-brand-badge">Admin</span>
    </div>
  )
}

export function AdminMetric({
  label,
  value,
  icon,
  tone,
}: {
  label: string
  value: ReactNode
  icon: AppIconName
  tone?: string
}) {
  const hue = tone || ({
    管理账号: 'projects',
    启用中: 'activeTasks',
    角色子账号: 'subaccounts',
    管理账号积分: 'ideas',
    文本模型: 'text',
    图片模型: 'image',
    视频模型: 'video',
    语音模型: 'audio',
    外部服务: 'workflow',
    已配密钥: 'ideas',
    健康服务: 'activeTasks',
    已开视频模型: 'video',
    全站已上架: 'projects',
    视频已上架: 'video',
    已路由能力: 'projects',
    喵导已开放: 'quality',
    接入底层模型: 'workflow',
    接入底层通道: 'workflow',
    'OpenLux 汇率': 'ideas',
    '预警 / 下架': 'video',
    全局白标模型: 'ideas',
    独立策略客户: 'video',
    单客例外户数: 'video',
    客户主账号: 'projects',
    内部白名单: 'workflow',
    存储状态: 'activeTasks',
    'TOS 已登记': 'assets',
    估算上游成本: 'quality',
  }[label] || 'total')
  return (
    <div className="nori-admin-metric fos-stat-tile" style={statTileStyle(hue)}>
      <div className="nori-admin-metric-top">
        <span>{label}</span>
        <span className="nori-admin-metric-icon"><AppIcon name={icon} className="h-4 w-4" /></span>
      </div>
      <strong>{value}</strong>
    </div>
  )
}

export function AdminAlert({
  tone,
  children,
  action,
  onDismiss,
}: {
  tone: 'error' | 'success' | 'warning'
  children: ReactNode
  action?: ReactNode
  onDismiss?: () => void
}) {
  const icon: AppIconName = tone === 'success' ? 'badgeCheck' : 'alert'
  return (
    <div className={`nori-admin-alert ${tone === 'success' ? 'is-ok' : tone === 'warning' ? 'is-warn' : 'is-error'}`} role={tone === 'error' ? 'alert' : 'status'}>
      <div className="nori-admin-alert-body">
        <AppIcon name={icon} className="mt-0.5 h-4 w-4 shrink-0" />
        <span>{children}</span>
      </div>
      {(action || onDismiss) ? (
        <div className="nori-admin-alert-actions">
          {action}
          {onDismiss ? (
            <button type="button" className="nori-admin-alert-dismiss" aria-label="关闭提示" onClick={onDismiss}>
              <AppIcon name="close" className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

export function AdminSearch({
  value,
  onChange,
  placeholder,
}: {
  value: string
  onChange: (value: string) => void
  placeholder: string
}) {
  return (
    <label className="nori-admin-search">
      <AppIcon name="search" />
      <input
        className="fos-input"
        aria-label={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
      />
      {value ? (
        <button
          type="button"
          className="nori-admin-search-clear"
          aria-label="清空搜索"
          onClick={() => onChange('')}
        >
          <AppIcon name="close" />
        </button>
      ) : null}
    </label>
  )
}

export function AdminEmpty({
  children,
  icon,
  description,
}: {
  children: ReactNode
  icon?: AppIconName
  description?: string
}) {
  return (
    <div className="nori-admin-panel nori-admin-empty">
      {icon ? <span className="nori-admin-empty-icon"><AppIcon name={icon} className="h-4 w-4" /></span> : null}
      <span>{children}</span>
      {description ? <p className="nori-admin-empty-desc">{description}</p> : null}
    </div>
  )
}

export function AdminLoading({ label = '正在加载数据…' }: { label?: string }) {
  return (
    <div className="nori-admin-panel nori-admin-loading" role="status" aria-live="polite">
      <div className="flex items-center gap-2 text-[12px] nori-admin-muted">
        <AppIcon name="loader" className="h-3.5 w-3.5 animate-spin" />
        <span>{label}</span>
      </div>
      <div className="nori-admin-skeleton-row w-2/3" />
      <div className="nori-admin-skeleton-row w-full" />
      <div className="nori-admin-skeleton-row w-4/5" />
    </div>
  )
}

export function AdminHealthBadge({
  status,
  latencyMs,
  missingLabel = '未检测',
}: {
  status?: 'healthy' | 'unhealthy'
  latencyMs?: number | null
  missingLabel?: string
}) {
  if (!status) {
    return <span className="nori-admin-health"><i />{missingLabel}</span>
  }
  const ok = status === 'healthy'
  return (
    <span className={`nori-admin-health ${ok ? 'is-ok' : 'is-bad'}`}>
      <i />
      {ok ? '正常' : '异常'}{latencyMs != null ? ` · ${latencyMs}ms` : ''}
    </span>
  )
}

export function PlatformAdminShell({
  active,
  eyebrow,
  title,
  description,
  actions,
  children,
}: {
  active: AdminNavKey
  eyebrow: string
  title: string
  description: string
  actions?: ReactNode
  children: ReactNode
}) {
  const { data: session } = useSession()
  const locale = useLocale()
  const username = session?.user?.name || 'Platform Admin'
  const note = SIDEBAR_NOTES[active]
  const current = NAV.find((item) => item.key === active) || NAV[0]

  return (
    <main className="nori-admin">
      <header className="nori-admin-header">
        <div className="nori-admin-header-left">
          <AdminBrand />
          <div className="nori-admin-breadcrumb" aria-label="当前位置">
            <span>{eyebrow}</span>
            <AppIcon name="chevronRight" />
            <strong>{title}</strong>
          </div>
        </div>
        <div className="nori-admin-header-end">
          <span className="nori-admin-environment"><i />LanmiaoTV 控制台</span>
          <span className="nori-admin-role-pill">
            <ShieldCheck />
            平台最高管理员
          </span>
          <NoriThemeToggle />
          <button
            type="button"
            className="nori-admin-logout"
            aria-label="退出管理控制台"
            onClick={() => void signOut({ callbackUrl: `/${locale}/admin/signin` })}
          >
            <AppIcon name="logout" className="h-4 w-4" /><span>退出</span>
          </button>
        </div>
      </header>

      <div className="nori-admin-layout">
        <aside className="nori-admin-sidebar">
          <div className="nori-admin-sidebar-inner">
            {NAV_GROUPS.map((group) => (
              <div key={group.key} className="nori-admin-nav-group">
                <p className="nori-admin-nav-label">{group.label}</p>
                <nav className="nori-admin-nav" aria-label={group.label}>
                  {NAV.filter((item) => item.group === group.key).map((item) => (
                    <Link
                      key={item.key}
                      href={`/admin/${item.href}`}
                      aria-current={item.key === active ? 'page' : undefined}
                      className={`nori-admin-nav-item${item.key === active ? ' is-active' : ''}`}
                      data-nav={item.key}
                    >
                      <span className="nori-admin-nav-icon"><AppIcon name={item.icon} className="h-4 w-4 shrink-0" /></span>
                      <span><strong>{item.label}</strong><small>{item.caption}</small></span>
                    </Link>
                  ))}
                </nav>
              </div>
            ))}
            <div className="nori-admin-sidebar-footer">
              <div className={`nori-admin-sidebar-note${note.tone === 'warn' ? ' is-warn' : ''}`}>
                <AppIcon name={note.icon} className="h-3.5 w-3.5" />
                <p>{note.text}</p>
              </div>
              <div className="nori-admin-user-card">
                <span className="nori-admin-user-avatar">{username.slice(0, 1).toUpperCase()}</span>
                <div className="nori-admin-user-meta">
                  <strong>{username}</strong>
                  <span>平台 Admin</span>
                </div>
              </div>
            </div>
          </div>
        </aside>

        <section className="nori-admin-content">
          <div className="nori-admin-content-inner">
            <nav className="nori-admin-mobile-nav" aria-label="平台管理导航">
              {NAV.map((item) => (
                <Link key={item.key} href={`/admin/${item.href}`} aria-current={item.key === active ? 'page' : undefined} className={item.key === active ? 'is-active' : undefined}>
                  <AppIcon name={item.icon} />{item.label}
                </Link>
              ))}
            </nav>
            <div className="nori-admin-pagehead">
              <div className="nori-admin-pagehead-copy">
                <span className="nori-admin-pagehead-icon"><AppIcon name={current.icon} /></span>
                <div>
                  <span className="nori-admin-kicker">{eyebrow}</span>
                  <h1 className="nori-admin-title">{title}</h1>
                  <p className="nori-admin-lead">{description}</p>
                </div>
              </div>
              {actions ? <div className="nori-admin-pagehead-actions">{actions}</div> : null}
            </div>
            {(active === 'services' || active === 'models' || active === 'customer-models') ? (
              <nav
                aria-label="模型与算力配置三步流程"
                className="mb-4 grid gap-2 sm:grid-cols-3"
              >
                {COMPUTE_PIPELINE_STEPS.map((item) => {
                  const isCurrent = item.key === active
                  return (
                    <Link
                      key={item.key}
                      href={`/admin/${item.key}`}
                      aria-current={isCurrent ? 'step' : undefined}
                      className={`group flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 transition ${
                        isCurrent
                          ? 'border-sky-400/50 bg-sky-500/12 text-white shadow-sm'
                          : 'border-white/10 bg-white/[0.025] text-white/70 hover:border-white/20 hover:bg-white/[0.05] hover:text-white'
                      }`}
                    >
                      <span
                        className={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold ${
                          isCurrent ? 'bg-sky-400 text-slate-950' : 'bg-white/10 text-white/70 group-hover:bg-white/15'
                        }`}
                      >
                        {item.step}
                      </span>
                      <span className="min-w-0">
                        <strong className="block text-[12.5px] font-semibold leading-tight">{item.title}</strong>
                        <small className="mt-0.5 block text-[11px] leading-snug text-white/55">{item.hint}</small>
                      </span>
                    </Link>
                  )
                })}
              </nav>
            ) : null}
            {children}
          </div>
        </section>
      </div>
    </main>
  )
}
