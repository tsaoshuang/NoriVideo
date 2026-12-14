'use client'

import { Fragment, useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { AdminAlert } from '@/components/admin/PlatformAdminShell'
import { AdminRedemptionCodesPanel } from '@/components/admin/AdminRedemptionCodesPanel'
import {
  STUDENT_ACCESS_FILTER_OPTIONS,
  StudentAccessExpiryModal,
  formatTrialDurationLabel,
  matchesStudentAccessFilter,
  resolveStudentAccessMeta,
  toDatetimeLocalInput,
  type StudentAccessExpiryTarget,
  type StudentAccessStatusFilter,
} from '@/components/invites/StudentAccessExpiryModal'
import { AppIcon, Copy, KeyRound, Plus, ShieldCheck } from '@/components/ui/icons'
import { apiFetch } from '@/lib/api-fetch'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import { copyTextToClipboard } from '@/lib/ui/clipboard'

type LedgerTabKey = 'teams' | 'personal' | 'issuers'
type LedgerRangeKey = 'all' | 'month' | '7d' | 'today'

const LEDGER_RANGE_LABELS: Record<LedgerRangeKey, string> = {
  all: '全部累计',
  month: '本月',
  '7d': '近 7 天',
  today: '今日',
}

function formatRoleLabel(role: string, accountLayer?: string, roleLabel?: string | null): string {
  const custom = (roleLabel || '').trim()
  const r = (role || '').trim().toLowerCase()
  const layer = (accountLayer || '').trim().toLowerCase()
  let base = '用户'
  if (layer === 'personal_user' || r === 'personal') base = '个人用户'
  else if (layer === 'team_admin' || r === 'admin') base = '团队主账号'
  else if (r === 'writer') base = '编剧'
  else if (r === 'storyboard') base = '分镜师'
  else if (layer === 'team_member' || r === 'member') base = '团队成员'
  else if (role) base = role
  return custom && custom !== base ? `${base} · ${custom}` : base
}

function buildPaginationPages(page: number, totalPages: number): Array<number | 'ellipsis'> {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, idx) => idx + 1)
  }
  const pages: Array<number | 'ellipsis'> = [1]
  const start = Math.max(2, page - 1)
  const end = Math.min(totalPages - 1, page + 1)
  if (start > 2) pages.push('ellipsis')
  for (let p = start; p <= end; p += 1) pages.push(p)
  if (end < totalPages - 1) pages.push('ellipsis')
  pages.push(totalPages)
  return pages
}

function formatShortDateTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}

interface AdminIssuerStudentItem {
  codeId: string
  redemptionId?: string | null
  code: string
  label: string | null
  redeemedAt: string | null
  userId: string
  name: string
  phoneMasked: string | null
  membershipTier: string
  accessUnlockedAt?: string | null
  accessExpiresAt?: string | null
  accessStatus?: string
  remainingPoints: number
  totalConsumedPoints: number
  totalConsumedCny: number
  periodConsumedPoints: number
  periodConsumedCny: number
  totalPaidCny: number
  paidOrderCount: number
  lastActiveAt: string | null
}

interface AdminUserConsumptionRow {
  userId: string
  name: string
  phoneMasked: string | null
  role: string
  roleLabel?: string | null
  accountLayer: string
  workspaceOwnerId?: string | null
  isTeamAccount?: boolean
  isTeamOwner?: boolean
  status: string
  membershipTier: string
  accessUnlockedAt?: string | null
  accessExpiresAt?: string | null
  accessStatus?: string
  inviteIssuerEnabled: boolean
  accessInviteCode: string | null
  invitedByUserId: string | null
  invitedByName: string | null
  invitedByPhoneMasked: string | null
  remainingPoints: number
  totalConsumedPoints: number
  totalConsumedCny: number
  periodConsumedPoints: number
  periodConsumedCny: number
  consumeTxCount: number
  totalPaidCny: number
  paidOrderCount: number
  createdAt: string
  lastActiveAt: string | null
}

interface AdminTeamConsumptionGroup {
  ownerUserId: string
  ownerName: string
  teamDisplayName: string
  phoneMasked: string | null
  status: string
  seatLimit: number | null
  memberCount: number
  totalAccounts: number
  activeConsumingAccounts: number
  ownerRemainingPoints: number
  membersRemainingPoints: number
  teamRemainingPoints: number
  ownerConsumedPoints: number
  ownerConsumedCny: number
  ownerPeriodConsumedPoints: number
  ownerPeriodConsumedCny: number
  membersConsumedPoints: number
  membersConsumedCny: number
  membersPeriodConsumedPoints: number
  membersPeriodConsumedCny: number
  totalConsumedPoints: number
  totalConsumedCny: number
  periodConsumedPoints: number
  periodConsumedCny: number
  consumeTxCount: number
  totalPaidCny: number
  paidOrderCount: number
  lastActiveAt: string | null
  createdAt: string
  matchedByMember: boolean
  owner: AdminUserConsumptionRow | null
  members: AdminUserConsumptionRow[]
}

interface AdminLedgerPagination {
  page: number
  pageSize: number
  total: number
  totalPages: number
}

interface AdminLedgerReconciliation {
  all: {
    totalUsers: number
    activeUsers: number
    totalConsumedPoints: number
    totalConsumedCny: number
    periodConsumedPoints: number
    periodConsumedCny: number
    totalPaidCny: number
  }
  team: {
    totalTeams: number
    totalMembers: number
    totalAccounts: number
    activeAccounts: number
    totalConsumedPoints: number
    totalConsumedCny: number
    periodConsumedPoints: number
    periodConsumedCny: number
    ownerConsumedPoints: number
    ownerConsumedCny: number
    membersConsumedPoints: number
    membersConsumedCny: number
    totalPaidCny: number
    sharePct: number
  }
  personal: {
    totalUsers: number
    activeUsers: number
    totalConsumedPoints: number
    totalConsumedCny: number
    periodConsumedPoints: number
    periodConsumedCny: number
    totalPaidCny: number
    sharePct: number
  }
}

interface AdminTeamLedgerSummary {
  totalTeams: number
  totalMembers: number
  totalAccounts: number
  activeAccounts: number
  totalConsumedPoints: number
  totalConsumedCny: number
  periodConsumedPoints: number
  periodConsumedCny: number
  ownerConsumedPoints: number
  ownerConsumedCny: number
  membersConsumedPoints: number
  membersConsumedCny: number
  totalPaidCny: number
}

interface AdminPersonalLedgerSummary {
  totalUsers: number
  activeUsers: number
  totalConsumedPoints: number
  totalConsumedCny: number
  periodConsumedPoints: number
  periodConsumedCny: number
  totalPaidCny: number
}

interface AdminIssuerLedgerSummary {
  totalIssuers: number
  filteredIssuers?: number
  activeIssuers: number
  totalStudents: number
  ownConsumedCny: number
  ownConsumedPoints: number
  studentsConsumedCny: number
  studentsConsumedPoints: number
  studentsPeriodConsumedCny: number
  studentsPeriodConsumedPoints: number
}

const EMPTY_RECONCILIATION: AdminLedgerReconciliation = {
  all: { totalUsers: 0, activeUsers: 0, totalConsumedPoints: 0, totalConsumedCny: 0, periodConsumedPoints: 0, periodConsumedCny: 0, totalPaidCny: 0 },
  team: { totalTeams: 0, totalMembers: 0, totalAccounts: 0, activeAccounts: 0, totalConsumedPoints: 0, totalConsumedCny: 0, periodConsumedPoints: 0, periodConsumedCny: 0, ownerConsumedPoints: 0, ownerConsumedCny: 0, membersConsumedPoints: 0, membersConsumedCny: 0, totalPaidCny: 0, sharePct: 0 },
  personal: { totalUsers: 0, activeUsers: 0, totalConsumedPoints: 0, totalConsumedCny: 0, periodConsumedPoints: 0, periodConsumedCny: 0, totalPaidCny: 0, sharePct: 0 },
}

const DEFAULT_PAGINATION: AdminLedgerPagination = {
  page: 1,
  pageSize: 15,
  total: 0,
  totalPages: 1,
}

function LedgerPaginationBar({
  pagination,
  loading,
  unitLabel,
  onPageChange,
  onPageSizeChange,
}: {
  pagination: AdminLedgerPagination
  loading: boolean
  unitLabel: string
  onPageChange: (nextPage: number) => void
  onPageSizeChange: (nextSize: number) => void
}) {
  const { page, pageSize, total, totalPages } = pagination
  const startIdx = total === 0 ? 0 : (page - 1) * pageSize + 1
  const endIdx = Math.min(total, page * pageSize)
  const pages = buildPaginationPages(page, totalPages)

  return (
    <div className="nori-ledger-pager" data-testid="admin-ledger-pagination">
      <div className="flex flex-wrap items-center gap-2">
        <span>
          共 <strong className="text-[var(--fos-text-1)]">{total}</strong> {unitLabel}
          {total > 0 ? ` · 当前第 ${startIdx}–${endIdx}` : ''} · 第 {page} / {totalPages} 页
        </span>
        <label className="inline-flex items-center gap-1.5 text-[11.5px]">
          <span>每页</span>
          <select
            aria-label="每页条数"
            value={pageSize}
            disabled={loading}
            onChange={(e) => onPageSizeChange(Number(e.target.value))}
            className="fos-input h-7 w-auto px-2 py-0 text-[11.5px]"
          >
            {[10, 15, 20, 50].map((size) => (
              <option key={size} value={size}>{size} 条</option>
            ))}
          </select>
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-1">
        <button
          type="button"
          disabled={loading || page <= 1}
          onClick={() => onPageChange(page - 1)}
          className="nori-ledger-page-btn"
        >
          上一页
        </button>
        {pages.map((item, idx) => (
          item === 'ellipsis' ? (
            <span key={`el-${idx}`} className="px-1.5 text-[var(--fos-text-4)]">…</span>
          ) : (
            <button
              key={item}
              type="button"
              disabled={loading}
              onClick={() => onPageChange(item)}
              className={`nori-ledger-page-btn ${item === page ? 'is-active' : ''}`}
            >
              {item}
            </button>
          )
        ))}
        <button
          type="button"
          disabled={loading || page >= totalPages}
          onClick={() => onPageChange(page + 1)}
          className="nori-ledger-page-btn"
        >
          下一页
        </button>
      </div>
    </div>
  )
}

interface AccessInviteCodeRow {
  id: string
  code: string
  issuerType?: string
  issuerUserId?: string | null
  fixedOwnerUserId?: string | null
  issuerName?: string | null
  issuerPhoneMasked?: string | null
  label: string | null
  maxUses: number
  usedCount: number
  bonusPoints: number
  status: string
  redeemedByUserId?: string | null
  redeemedByName?: string | null
  redeemedByPhoneMasked?: string | null
  redeemedByMembershipTier?: string | null
  redeemedByAccessExpiresAt?: string | null
  redeemedByAccessStatus?: string | null
  redeemedAt?: string | null
  expiresAt: string | null
  trialDurationHours?: number | null
  createdByUserId?: string | null
  createdByName?: string | null
  createdAt: string
}

interface AccessCodeSummary {
  totalCodes: number
  activeCodes: number
  redeemedCodes?: number
  totalRedemptions: number
}

function summarizeClientAccessCodes(items: AccessInviteCodeRow[]): AccessCodeSummary {
  let activeCodes = 0
  let redeemedCodes = 0
  let totalRedemptions = 0
  for (const item of items) {
    if (item.status === 'active') activeCodes += 1
    if (item.status === 'redeemed' || (item.maxUses === 1 && Boolean(item.redeemedByUserId))) {
      redeemedCodes += 1
    }
    totalRedemptions += item.usedCount
  }
  return {
    totalCodes: items.length,
    activeCodes,
    redeemedCodes,
    totalRedemptions,
  }
}

interface IssuerFixedCodeSummary {
  id: string
  code: string
  status: string
  maxUses: number
  usedCount: number
  expiresAt: string | null
  trialDurationHours?: number | null
  bonusPoints: number
}

type TrialDurationPresetKey = 'keep' | 'permanent' | '24h' | '3d' | '7d' | '30d' | 'custom'

function resolveTrialPresetFromHours(hours: number | null | undefined): {
  preset: Exclude<TrialDurationPresetKey, 'keep'>
  customDays: string
} {
  if (hours == null || !Number.isFinite(hours) || hours <= 0) {
    return { preset: 'permanent', customDays: '' }
  }
  if (hours === 24) return { preset: '24h', customDays: '' }
  if (hours === 72) return { preset: '3d', customDays: '' }
  if (hours === 168) return { preset: '7d', customDays: '' }
  if (hours === 720) return { preset: '30d', customDays: '' }
  return { preset: 'custom', customDays: String(Math.max(1, Math.round(hours / 24))) }
}

function buildTrialDurationPatch(
  preset: TrialDurationPresetKey,
  customDays: string,
): { patch: Record<string, unknown>; error?: string } {
  if (preset === 'keep') return { patch: {} }
  if (preset === 'permanent') return { patch: { trialDurationHours: null } }
  if (preset === '24h') return { patch: { trialDurationHours: 24 } }
  if (preset === '3d') return { patch: { trialDurationDays: 3 } }
  if (preset === '7d') return { patch: { trialDurationDays: 7 } }
  if (preset === '30d') return { patch: { trialDurationDays: 30 } }
  const parsed = Number.parseInt(customDays.trim(), 10)
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > 3650) {
    return { patch: {}, error: '单人试用自定义天数需为 1–3650 之间的整数（若需永久请选「永久有效」）。' }
  }
  return { patch: { trialDurationDays: parsed } }
}

interface InviteIssuerRow {
  userId: string
  name: string
  role: string
  accountLayer: string
  phoneMasked: string | null
  status: string
  enabled: boolean
  quota: number | null
  bonusPoints: number
  grantedAt: string | null
  fixedCode?: IssuerFixedCodeSummary | null
  issuedCount: number
  redeemedCount: number
  ownRemainingPoints?: number
  ownConsumedCny?: number
  ownConsumedPoints?: number
  ownPeriodConsumedCny?: number
  ownPeriodConsumedPoints?: number
  totalConsumedCny: number
  totalConsumedPoints: number
  periodConsumedCny?: number
  periodConsumedPoints?: number
  totalPaidCny: number
  students?: AdminIssuerStudentItem[]
}

interface InviteIssuerSummary {
  totalIssuers: number
  activeIssuers: number
  totalRedeemed: number
  totalOwnConsumedCny?: number
  totalOwnConsumedPoints?: number
  totalConsumedCny: number
  totalConsumedPoints: number
}

export function PlatformAdminAccessCodesCard() {
  // Separated Reconciliation Consumption Ledger state (Teams vs Personal vs Issuers + Server Pagination)
  const [ledgerTab, setLedgerTab] = useState<LedgerTabKey>('teams')
  const [ledgerRange, setLedgerRange] = useState<LedgerRangeKey>('all')
  const [ledgerSearch, setLedgerSearch] = useState('')
  const [ledgerActiveOnly, setLedgerActiveOnly] = useState(false)
  const [ledgerPageSize, setLedgerPageSize] = useState(15)
  const [teamPage, setTeamPage] = useState(1)
  const [personalPage, setPersonalPage] = useState(1)
  const [issuerPage, setIssuerPage] = useState(1)
  const [ledgerLoading, setLedgerLoading] = useState(true)
  const [reconciliation, setReconciliation] = useState<AdminLedgerReconciliation>(EMPTY_RECONCILIATION)
  const [teamGroups, setTeamGroups] = useState<AdminTeamConsumptionGroup[]>([])
  const [teamSummary, setTeamSummary] = useState<AdminTeamLedgerSummary>(EMPTY_RECONCILIATION.team)
  const [teamPagination, setTeamPagination] = useState<AdminLedgerPagination>(DEFAULT_PAGINATION)
  const [personalRows, setPersonalRows] = useState<AdminUserConsumptionRow[]>([])
  const [personalSummary, setPersonalSummary] = useState<AdminPersonalLedgerSummary>(EMPTY_RECONCILIATION.personal)
  const [personalPagination, setPersonalPagination] = useState<AdminLedgerPagination>(DEFAULT_PAGINATION)
  const [ledgerIssuers, setLedgerIssuers] = useState<InviteIssuerRow[]>([])
  const [issuerLedgerSummary, setIssuerLedgerSummary] = useState<AdminIssuerLedgerSummary | null>(null)
  const [issuerPagination, setIssuerPagination] = useState<AdminLedgerPagination>({ page: 1, pageSize: 15, total: 0, totalPages: 1 })
  const [expandedTeamIds, setExpandedTeamIds] = useState<Record<string, boolean>>({})
  const [teamActiveMembersOnlyIds, setTeamActiveMembersOnlyIds] = useState<Record<string, boolean>>({})
  const [collapsedIssuerIds, setCollapsedIssuerIds] = useState<Record<string, boolean>>({})
  const [expandedWhitelistIssuerIds, setExpandedWhitelistIssuerIds] = useState<Record<string, boolean>>({})
  const ledgerReqSeqRef = useRef(0)

  // Whitelisted issuers state
  const [issuers, setIssuers] = useState<InviteIssuerRow[]>([])
  const [issuerSummary, setIssuerSummary] = useState<InviteIssuerSummary>({
    totalIssuers: 0,
    activeIssuers: 0,
    totalRedeemed: 0,
    totalOwnConsumedCny: 0,
    totalOwnConsumedPoints: 0,
    totalConsumedCny: 0,
    totalConsumedPoints: 0,
  })
  const [issuersLoading, setIssuersLoading] = useState(true)
  const [issuerSaving, setIssuerSaving] = useState(false)
  const [issuerSearch, setIssuerSearch] = useState('')
  const [identifierInput, setIdentifierInput] = useState('')
  const [quotaInput, setQuotaInput] = useState('100')
  const [issuerBonusInput, setIssuerBonusInput] = useState('0')
  const [issuerTrialPreset, setIssuerTrialPreset] = useState<Exclude<TrialDurationPresetKey, 'custom'>>('keep')
  const [togglingIssuerId, setTogglingIssuerId] = useState<string | null>(null)

  // Official & whitelisted access codes state
  const [platformCodes, setPlatformCodes] = useState<AccessInviteCodeRow[]>([])
  const [whitelistedCodes, setWhitelistedCodes] = useState<AccessInviteCodeRow[]>([])
  const [whitelistedSearch, setWhitelistedSearch] = useState('')
  const [summary, setSummary] = useState<AccessCodeSummary>({
    totalCodes: 0,
    activeCodes: 0,
    redeemedCodes: 0,
    totalRedemptions: 0,
  })
  const [platformSummary, setPlatformSummary] = useState<AccessCodeSummary>({
    totalCodes: 0,
    activeCodes: 0,
    redeemedCodes: 0,
    totalRedemptions: 0,
  })
  const [whitelistedSummary, setWhitelistedSummary] = useState<AccessCodeSummary>({
    totalCodes: 0,
    activeCodes: 0,
    redeemedCodes: 0,
    totalRedemptions: 0,
  })
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)
  const [togglingId, setTogglingId] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const [customCode, setCustomCode] = useState('')
  const [label, setLabel] = useState('')
  const [maxUses, setMaxUses] = useState('1')
  const [bonusPoints, setBonusPoints] = useState('0')
  const [createTrialPreset, setCreateTrialPreset] = useState<Exclude<TrialDurationPresetKey, 'keep'>>('permanent')
  const [createTrialCustomDays, setCreateTrialCustomDays] = useState('')
  const [editingCode, setEditingCode] = useState<{
    id: string
    code: string
    maxUses: number
    expiresAt: string | null
    trialDurationHours?: number | null
    source: 'issuers' | 'codes'
  } | null>(null)
  const [editCodeMaxUses, setEditCodeMaxUses] = useState('100')
  const [editCodeExpiresLocal, setEditCodeExpiresLocal] = useState('')
  const [editCodeTrialPreset, setEditCodeTrialPreset] = useState<Exclude<TrialDurationPresetKey, 'keep'>>('permanent')
  const [editCodeTrialCustomDays, setEditCodeTrialCustomDays] = useState('')
  const [savingCodeEdit, setSavingCodeEdit] = useState(false)
  const [studentAccessFilter, setStudentAccessFilter] = useState<StudentAccessStatusFilter>('all')
  const [expiryModalTarget, setExpiryModalTarget] = useState<StudentAccessExpiryTarget | null>(null)

  const loadConsumptionLedger = useCallback(async (overrides?: {
    range?: LedgerRangeKey
    q?: string
    activeOnly?: boolean
    pageSize?: number
    teamPage?: number
    personalPage?: number
    issuerPage?: number
  }) => {
    const reqId = ++ledgerReqSeqRef.current
    const range = overrides?.range ?? ledgerRange
    const q = overrides?.q ?? ledgerSearch
    const activeOnly = overrides?.activeOnly ?? ledgerActiveOnly
    const pageSize = overrides?.pageSize ?? ledgerPageSize
    const nextTeamPage = overrides?.teamPage ?? teamPage
    const nextPersonalPage = overrides?.personalPage ?? personalPage
    const nextIssuerPage = overrides?.issuerPage ?? issuerPage

    setLedgerLoading(true)
    try {
      const params = new URLSearchParams({
        range,
        teamPage: String(nextTeamPage),
        teamPageSize: String(pageSize),
        personalPage: String(nextPersonalPage),
        personalPageSize: String(pageSize),
        issuerPage: String(nextIssuerPage),
        issuerPageSize: String(pageSize),
      })
      if (q.trim()) params.set('q', q.trim())
      if (activeOnly) params.set('activeOnly', '1')

      const res = await apiFetch(`/api/admin/accounts/consumption-ledger?${params.toString()}`, { cache: 'no-store' })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '加载算力消耗账本失败'))
      if (reqId !== ledgerReqSeqRef.current) return

      const data = (await res.json()) as {
        reconciliation?: AdminLedgerReconciliation
        teamLedger?: {
          summary?: AdminTeamLedgerSummary
          pagination?: AdminLedgerPagination
          items?: AdminTeamConsumptionGroup[]
        }
        personalLedger?: {
          summary?: AdminPersonalLedgerSummary
          pagination?: AdminLedgerPagination
          items?: AdminUserConsumptionRow[]
        }
        issuerLedger?: {
          summary?: AdminIssuerLedgerSummary
          pagination?: AdminLedgerPagination
          issuers?: InviteIssuerRow[]
        }
      }
      if (data.reconciliation) setReconciliation(data.reconciliation)
      setTeamGroups(Array.isArray(data.teamLedger?.items) ? data.teamLedger!.items! : [])
      if (data.teamLedger?.summary) setTeamSummary(data.teamLedger.summary)
      if (data.teamLedger?.pagination) setTeamPagination(data.teamLedger.pagination)

      setPersonalRows(Array.isArray(data.personalLedger?.items) ? data.personalLedger!.items! : [])
      if (data.personalLedger?.summary) setPersonalSummary(data.personalLedger.summary)
      if (data.personalLedger?.pagination) setPersonalPagination(data.personalLedger.pagination)

      setLedgerIssuers(Array.isArray(data.issuerLedger?.issuers) ? data.issuerLedger!.issuers! : [])
      if (data.issuerLedger?.summary) setIssuerLedgerSummary(data.issuerLedger.summary)
      if (data.issuerLedger?.pagination) setIssuerPagination(data.issuerLedger.pagination)
    } catch (err) {
      if (reqId !== ledgerReqSeqRef.current) return
      setError(err instanceof Error ? err.message : '加载算力消耗账本失败')
    } finally {
      if (reqId === ledgerReqSeqRef.current) {
        setLedgerLoading(false)
      }
    }
  }, [issuerPage, ledgerActiveOnly, ledgerPageSize, ledgerRange, ledgerSearch, personalPage, teamPage])

  const loadIssuers = useCallback(async (q = '') => {
    setIssuersLoading(true)
    try {
      const qs = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''
      const res = await apiFetch(`/api/admin/invite-issuers${qs}`, { cache: 'no-store' })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '加载白名单列表失败'))
      const data = (await res.json()) as {
        summary?: InviteIssuerSummary
        issuers?: InviteIssuerRow[]
      }
      setIssuers(Array.isArray(data.issuers) ? data.issuers : [])
      if (data.summary) setIssuerSummary(data.summary)
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载白名单列表失败')
    } finally {
      setIssuersLoading(false)
    }
  }, [])

  const loadCodes = useCallback(async () => {
    setLoading(true)
    try {
      const res = await apiFetch('/api/admin/access-codes', { cache: 'no-store' })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '加载准入邀请码失败'))
      const data = (await res.json()) as {
        summary?: AccessCodeSummary
        platformSummary?: AccessCodeSummary
        whitelistedSummary?: AccessCodeSummary
        platformCodes?: AccessInviteCodeRow[]
        whitelistedCodes?: AccessInviteCodeRow[]
        codes?: AccessInviteCodeRow[]
      }
      const allCodes = Array.isArray(data.codes) ? data.codes : []
      const nextPlatformCodes = Array.isArray(data.platformCodes)
        ? data.platformCodes
        : allCodes.filter((item) => item.issuerType !== 'whitelisted_issuer')
      const nextWhitelistedCodes = Array.isArray(data.whitelistedCodes)
        ? data.whitelistedCodes
        : allCodes.filter((item) => item.issuerType === 'whitelisted_issuer')

      setPlatformCodes(nextPlatformCodes)
      setWhitelistedCodes(nextWhitelistedCodes)
      setSummary(data.summary ?? summarizeClientAccessCodes(allCodes))
      setPlatformSummary(data.platformSummary ?? summarizeClientAccessCodes(nextPlatformCodes))
      setWhitelistedSummary(data.whitelistedSummary ?? summarizeClientAccessCodes(nextWhitelistedCodes))
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载准入邀请码失败')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void Promise.all([loadIssuers(), loadCodes(), loadConsumptionLedger({ range: 'all', q: '' })])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadIssuers, loadCodes])

  const handleGrantIssuer = async (event: FormEvent) => {
    event.preventDefault()
    if (issuerSaving) return
    const cleanId = identifierInput.trim()
    if (!cleanId) {
      setError('请输入要开白的 11 位手机号或用户名。')
      return
    }
    setIssuerSaving(true)
    setError('')
    setNotice('')
    try {
      const parsedQuota = quotaInput.trim() === '' ? null : Number.parseInt(quotaInput.trim(), 10)
      const parsedBonus = Number.parseInt(issuerBonusInput.trim() || '0', 10)
      const { patch: issuerTrialPatch } = buildTrialDurationPatch(issuerTrialPreset, '')
      const res = await apiFetch('/api/admin/invite-issuers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: cleanId,
          enabled: true,
          quota: parsedQuota,
          bonusPoints: Number.isFinite(parsedBonus) ? parsedBonus : 0,
          ...issuerTrialPatch,
        }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '开白操作失败'))
      const data = (await res.json()) as { issuer?: { name: string; phoneMasked: string | null; quota: number | null } }
      setIdentifierInput('')
      setNotice(
        `已为「${data.issuer?.name || cleanId}」${data.issuer?.phoneMasked ? `（${data.issuer.phoneMasked}）` : ''}开通邀请码分发白名单（配额：${data.issuer?.quota ?? '不限'}）。`,
      )
      await Promise.all([loadIssuers(issuerSearch), loadCodes(), loadConsumptionLedger()])
    } catch (err) {
      setError(err instanceof Error ? err.message : '开白操作失败')
    } finally {
      setIssuerSaving(false)
    }
  }

  const handleToggleIssuer = async (row: InviteIssuerRow, disableUnusedOnRevoke = false) => {
    if (togglingIssuerId) return
    setTogglingIssuerId(row.userId)
    setError('')
    setNotice('')
    const nextEnabled = !row.enabled
    try {
      const res = await apiFetch('/api/admin/invite-issuers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: row.userId,
          enabled: nextEnabled,
          quota: row.quota,
          bonusPoints: row.bonusPoints,
          disableUnusedOnRevoke,
        }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '更新白名单状态失败'))
      const data = (await res.json()) as { issuer?: { disabledUnusedCount?: number } }
      setNotice(
        nextEnabled
          ? `已重新为「${row.name}」开启邀请码分发白名单。`
          : `已关闭「${row.name}」的发码权限${data.issuer?.disabledUnusedCount ? `，并同步作废 ${data.issuer.disabledUnusedCount} 枚未使用邀请码` : '（历史数据仍可读）'}。`,
      )
      await Promise.all([loadIssuers(issuerSearch), loadCodes(), loadConsumptionLedger()])
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新白名单状态失败')
    } finally {
      setTogglingIssuerId(null)
    }
  }

  const handleEditIssuerQuota = (row: InviteIssuerRow) => {
    setIdentifierInput(row.name)
    setQuotaInput(row.quota === null ? '' : String(row.quota))
    setIssuerBonusInput(String(row.bonusPoints))
    setIssuerTrialPreset('keep')
    setNotice(`已填入「${row.name}」当前配额参数，修改后点击「开白 / 更新」即可保存。`)
  }

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault()
    if (creating) return
    const trialResult = buildTrialDurationPatch(createTrialPreset, createTrialCustomDays)
    if (trialResult.error) {
      setError(trialResult.error)
      return
    }
    setCreating(true)
    setError('')
    setNotice('')
    try {
      const res = await apiFetch('/api/admin/access-codes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: customCode.trim() || undefined,
          label: label.trim() || undefined,
          maxUses: Number.parseInt(maxUses || '1', 10),
          bonusPoints: Number.parseInt(bonusPoints || '0', 10),
          ...trialResult.patch,
        }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '生成邀请码失败'))
      const data = (await res.json()) as { code?: AccessInviteCodeRow }
      setCustomCode('')
      setLabel('')
      setNotice(`已生成平台唯一邀请码：${data.code?.code || ''}`)
      await loadCodes()
    } catch (err) {
      setError(err instanceof Error ? err.message : '生成邀请码失败')
    } finally {
      setCreating(false)
    }
  }

  const handleToggleStatus = async (row: AccessInviteCodeRow) => {
    if (togglingId) return
    setTogglingId(row.id)
    setError('')
    setNotice('')
    const nextStatus = row.status === 'active' ? 'disabled' : 'active'
    try {
      const res = await apiFetch('/api/admin/access-codes', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: row.id, status: nextStatus }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '更新邀请码状态失败'))
      setNotice(`邀请码 ${row.code} 已${nextStatus === 'active' ? '重新启用' : '停用'}。`)
      await loadCodes()
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新邀请码状态失败')
    } finally {
      setTogglingId(null)
    }
  }

  const handleCopy = async (row: { id: string; code: string }) => {
    await copyTextToClipboard(row.code)
    setCopiedId(row.id)
    window.setTimeout(() => setCopiedId((prev) => (prev === row.id ? null : prev)), 1500)
  }

  const startEditAccessCode = (
    target: { id: string; code: string; maxUses: number; expiresAt: string | null; trialDurationHours?: number | null },
    source: 'issuers' | 'codes' = 'codes',
  ) => {
    setEditingCode({ ...target, source })
    setEditCodeMaxUses(String(target.maxUses))
    setEditCodeExpiresLocal(toDatetimeLocalInput(target.expiresAt))
    const resolvedTrial = resolveTrialPresetFromHours(target.trialDurationHours)
    setEditCodeTrialPreset(resolvedTrial.preset)
    setEditCodeTrialCustomDays(resolvedTrial.customDays)
    setError('')
  }

  const handleSaveAccessCodeEdit = async (event: FormEvent) => {
    event.preventDefault()
    if (!editingCode || savingCodeEdit) return
    const nextMaxUses = Number.parseInt(editCodeMaxUses.trim() || '0', 10)
    if (!Number.isFinite(nextMaxUses) || nextMaxUses < 0) {
      setError('可用次数上限需为 >= 0 的整数（0 表示不限）。')
      return
    }
    const trialResult = buildTrialDurationPatch(editCodeTrialPreset, editCodeTrialCustomDays)
    if (trialResult.error) {
      setError(trialResult.error)
      return
    }
    let nextExpiresAt: string | null = null
    if (editCodeExpiresLocal.trim()) {
      const d = new Date(editCodeExpiresLocal)
      if (Number.isNaN(d.getTime())) {
        setError('截止时间格式无效。')
        return
      }
      nextExpiresAt = d.toISOString()
    }
    setSavingCodeEdit(true)
    setError('')
    try {
      const res = await apiFetch('/api/admin/access-codes', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: editingCode.id,
          maxUses: nextMaxUses,
          expiresAt: nextExpiresAt,
          ...trialResult.patch,
        }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '更新邀请码参数失败'))
      setNotice(`邀请码 ${editingCode.code} 配额、有效期与单人试用期限已更新。`)
      setEditingCode(null)
      await Promise.all([loadIssuers(issuerSearch), loadCodes()])
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新邀请码参数失败')
    } finally {
      setSavingCodeEdit(false)
    }
  }

  const handleToggleFixedCodeStatus = async (fc: IssuerFixedCodeSummary) => {
    if (togglingId) return
    setTogglingId(fc.id)
    setError('')
    const nextStatus = fc.status === 'active' ? 'disabled' : 'active'
    try {
      const res = await apiFetch('/api/admin/access-codes', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: fc.id, status: nextStatus }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '更新固定邀请码状态失败'))
      setNotice(`固定邀请码 ${fc.code} 已${nextStatus === 'active' ? '启用' : '停用'}。`)
      await Promise.all([loadIssuers(issuerSearch), loadCodes()])
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新固定邀请码状态失败')
    } finally {
      setTogglingId(null)
    }
  }

  const openStudentExpiryModal = (student: {
    userId: string
    name: string
    phoneMasked?: string | null
    accessExpiresAt?: string | null
    accessStatus?: string
    membershipTier?: string
  }) => {
    setExpiryModalTarget({
      userId: student.userId,
      nicknameMasked: student.name,
      phoneMasked: student.phoneMasked ?? null,
      accessExpiresAt: student.accessExpiresAt ?? null,
      accessStatus: student.accessStatus,
      membershipTier: student.membershipTier,
    })
  }

  const renderStudentAccessFilterBar = (students: AdminIssuerStudentItem[]) => (
    <div className="mb-2.5 flex flex-wrap items-center gap-1.5" data-testid="admin-student-access-filters">
      {STUDENT_ACCESS_FILTER_OPTIONS.map((opt) => {
        const count = students.filter((st) => matchesStudentAccessFilter(st, opt.key)).length
        const active = studentAccessFilter === opt.key
        return (
          <button
            key={opt.key}
            type="button"
            data-testid={`admin-student-filter-${opt.key}`}
            onClick={() => setStudentAccessFilter(opt.key)}
            className={`rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors ${
              active
                ? 'border-sky-400/45 bg-sky-500/15 text-sky-200'
                : 'border-white/10 bg-white/[0.03] text-white/60 hover:text-white'
            }`}
          >
            {opt.label} ({count})
          </button>
        )
      })}
    </div>
  )

  const renderAccessCodeEditForm = (titlePrefix: string) => {
    if (!editingCode) return null
    return (
      <form onSubmit={(e) => void handleSaveAccessCodeEdit(e)} className="grid gap-3 rounded-xl border border-sky-400/30 bg-sky-500/10 p-3.5 md:grid-cols-12" data-testid="admin-edit-access-code-form">
        <div className="flex items-center font-mono text-[12px] font-semibold text-sky-200 md:col-span-2">
          {titlePrefix} {editingCode.code}
        </div>
        <label className="space-y-1 text-[11.5px] md:col-span-2">
          <span className="text-white/70">可用上限 (0=不限)</span>
          <input type="number" min={0} max={100000} value={editCodeMaxUses} onChange={(e) => setEditCodeMaxUses(e.target.value)} className="fos-input h-8 w-full font-mono text-[12px]" />
        </label>
        <label className="space-y-1 text-[11.5px] md:col-span-3">
          <span className="text-white/70">码有效期截止（清空=永久）</span>
          <input type="datetime-local" value={editCodeExpiresLocal} onChange={(e) => setEditCodeExpiresLocal(e.target.value)} className="fos-input h-8 w-full font-mono text-[11.5px]" />
        </label>
        <label className="space-y-1 text-[11.5px] md:col-span-3">
          <span className="text-white/70">单人试用期限</span>
          <div className="flex items-center gap-1.5">
            <select
              aria-label="编辑单人试用期限"
              data-testid="admin-edit-trial-preset-select"
              value={editCodeTrialPreset}
              onChange={(e) => setEditCodeTrialPreset(e.target.value as Exclude<TrialDurationPresetKey, 'keep'>)}
              className="fos-input h-8 flex-1 text-[12px]"
            >
              <option value="permanent">永久有效</option>
              <option value="24h">24小时</option>
              <option value="3d">3天</option>
              <option value="7d">7天</option>
              <option value="30d">30天</option>
              <option value="custom">自定义天数</option>
            </select>
            {editCodeTrialPreset === 'custom' ? (
              <input
                type="number"
                min={1}
                max={3650}
                value={editCodeTrialCustomDays}
                onChange={(e) => setEditCodeTrialCustomDays(e.target.value)}
                placeholder="天数"
                aria-label="编辑单人试用天数"
                data-testid="admin-edit-trial-custom-days-input"
                className="fos-input h-8 w-[76px] font-mono text-[12px]"
              />
            ) : null}
          </div>
        </label>
        <div className="flex items-end justify-end gap-1.5 md:col-span-2">
          <button type="submit" disabled={savingCodeEdit} data-testid="admin-edit-access-code-save-btn" className="fos-btn fos-btn-primary fos-btn-sm">保存</button>
          <button type="button" onClick={() => setEditingCode(null)} className="fos-btn fos-btn-ghost fos-btn-sm">取消</button>
        </div>
      </form>
    )
  }

  return (
    <div className="mt-6 space-y-6">
      {/* 0) Separated Reconciliation Consumption Ledger: Teams vs Personal vs Issuers + Pagination */}
      <section className="nori-admin-panel" data-testid="admin-consumption-ledger">
        <div className="nori-admin-panel-head">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <AppIcon name="receipt" className="h-4 w-4 text-[var(--fos-warning)]" />
              <h2>全站消耗对账账本</h2>
              <span className="nori-admin-pill">
                有消耗账号 {reconciliation.all.activeUsers} / {reconciliation.all.totalUsers}
              </span>
            </div>
            <p>
              团队消耗、个人消耗与开码学员严格分账统计，账目一一对应、互不混算。
            </p>
          </div>
          <div className="nori-ledger-tabs" role="tablist" aria-label="账本分类">
            <button
              type="button"
              role="tab"
              aria-selected={ledgerTab === 'teams'}
              data-testid="admin-ledger-tab-teams"
              onClick={() => setLedgerTab('teams')}
              className={`nori-ledger-tab ${ledgerTab === 'teams' ? 'is-active' : ''}`}
            >
              <span>团队账本</span>
              <span className="nori-ledger-tab-count">{teamPagination.total}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={ledgerTab === 'personal'}
              data-testid="admin-ledger-tab-personal"
              onClick={() => setLedgerTab('personal')}
              className={`nori-ledger-tab ${ledgerTab === 'personal' ? 'is-active' : ''}`}
            >
              <span>个人账本</span>
              <span className="nori-ledger-tab-count">{personalPagination.total}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={ledgerTab === 'issuers'}
              data-testid="admin-ledger-tab-issuers"
              onClick={() => setLedgerTab('issuers')}
              className={`nori-ledger-tab ${ledgerTab === 'issuers' ? 'is-active' : ''}`}
            >
              <span>开码学员账本</span>
              <span className="nori-ledger-tab-count">{issuerPagination.total}</span>
            </button>
          </div>
        </div>

        <div className="nori-admin-panel-body space-y-4">
          {/* 3-Card Site Reconciliation Strip: Site Total = Team + Personal */}
          {(() => {
            const isAll = ledgerRange === 'all'
            const allPoints = isAll ? reconciliation.all.totalConsumedPoints : reconciliation.all.periodConsumedPoints
            const allCny = isAll ? reconciliation.all.totalConsumedCny : reconciliation.all.periodConsumedCny
            const teamPoints = isAll ? reconciliation.team.totalConsumedPoints : reconciliation.team.periodConsumedPoints
            const teamCny = isAll ? reconciliation.team.totalConsumedCny : reconciliation.team.periodConsumedCny
            const personalPoints = isAll ? reconciliation.personal.totalConsumedPoints : reconciliation.personal.periodConsumedPoints
            const personalCny = isAll ? reconciliation.personal.totalConsumedCny : reconciliation.personal.periodConsumedCny

            return (
              <div className="nori-ledger-kpis" data-testid="admin-ledger-reconciliation-kpis">
                <div className="nori-ledger-kpi">
                  <div className="nori-ledger-kpi-top">
                    <span>全站{LEDGER_RANGE_LABELS[ledgerRange]}消耗</span>
                    <span className="nori-ledger-kpi-badge">100% · {reconciliation.all.totalUsers} 账号</span>
                  </div>
                  <div className="nori-ledger-kpi-value">
                    {allPoints.toLocaleString('zh-CN')} <span className="text-[12px] font-medium text-[var(--fos-text-3)]">积分</span>
                  </div>
                  <div className="nori-ledger-kpi-sub">
                    <span>¥{allCny.toFixed(2)}</span>
                    <span>·</span>
                    <span>活跃消耗 {reconciliation.all.activeUsers} 户</span>
                    <span>·</span>
                    <span className="text-[var(--fos-success)]">实付充值 ¥{reconciliation.all.totalPaidCny.toFixed(2)}</span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setLedgerTab('teams')}
                  data-testid="admin-ledger-kpi-team"
                  className={`nori-ledger-kpi is-clickable ${ledgerTab === 'teams' ? 'is-selected' : ''}`}
                >
                  <div className="nori-ledger-kpi-top">
                    <span>团队账号合计</span>
                    <span className="nori-ledger-kpi-badge">
                      占 {reconciliation.team.sharePct}% · {reconciliation.team.totalTeams} 团队
                    </span>
                  </div>
                  <div className="nori-ledger-kpi-value text-[var(--fos-warning)]">
                    {teamPoints.toLocaleString('zh-CN')} <span className="text-[12px] font-medium text-[var(--fos-text-3)]">积分</span>
                  </div>
                  <div className="nori-ledger-kpi-sub">
                    <span>¥{teamCny.toFixed(2)}</span>
                    <span>·</span>
                    <span>主号 + {reconciliation.team.totalMembers} 成员（活跃 {reconciliation.team.activeAccounts}）</span>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setLedgerTab('personal')}
                  data-testid="admin-ledger-kpi-personal"
                  className={`nori-ledger-kpi is-clickable ${ledgerTab === 'personal' ? 'is-selected' : ''}`}
                >
                  <div className="nori-ledger-kpi-top">
                    <span>个人账号合计</span>
                    <span className="nori-ledger-kpi-badge">
                      占 {reconciliation.personal.sharePct}% · {reconciliation.personal.totalUsers} 户
                    </span>
                  </div>
                  <div className="nori-ledger-kpi-value text-[var(--fos-info)]">
                    {personalPoints.toLocaleString('zh-CN')} <span className="text-[12px] font-medium text-[var(--fos-text-3)]">积分</span>
                  </div>
                  <div className="nori-ledger-kpi-sub">
                    <span>¥{personalCny.toFixed(2)}</span>
                    <span>·</span>
                    <span>有消耗 {reconciliation.personal.activeUsers} 户</span>
                    <span>·</span>
                    <span className="text-[var(--fos-success)]">充值 ¥{reconciliation.personal.totalPaidCny.toFixed(2)}</span>
                  </div>
                </button>
              </div>
            )
          })()}

          {/* Period, Active-Only & Search Toolbar */}
          <div className="nori-ledger-toolbar">
            <div className="flex flex-wrap items-center gap-2">
              <div className="nori-ledger-tabs" role="group" aria-label="统计周期">
                {(['all', 'month', '7d', 'today'] as LedgerRangeKey[]).map((key) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {
                      setLedgerRange(key)
                      setTeamPage(1)
                      setPersonalPage(1)
                      setIssuerPage(1)
                      void loadConsumptionLedger({ range: key, teamPage: 1, personalPage: 1, issuerPage: 1 })
                    }}
                    className={`nori-ledger-tab !h-[26px] !px-2.5 !text-[11.5px] ${ledgerRange === key ? 'is-active' : ''}`}
                  >
                    {LEDGER_RANGE_LABELS[key]}
                  </button>
                ))}
              </div>

              <button
                type="button"
                aria-pressed={ledgerActiveOnly}
                data-testid="admin-ledger-active-only-toggle"
                onClick={() => {
                  const next = !ledgerActiveOnly
                  setLedgerActiveOnly(next)
                  setTeamPage(1)
                  setPersonalPage(1)
                  setIssuerPage(1)
                  void loadConsumptionLedger({ activeOnly: next, teamPage: 1, personalPage: 1, issuerPage: 1 })
                }}
                className={`nori-ledger-filter-btn ${ledgerActiveOnly ? 'is-active' : ''}`}
              >
                <span>{ledgerActiveOnly ? '✓ ' : ''}仅看有消耗</span>
              </button>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault()
                setTeamPage(1)
                setPersonalPage(1)
                setIssuerPage(1)
                void loadConsumptionLedger({ q: ledgerSearch, teamPage: 1, personalPage: 1, issuerPage: 1 })
              }}
              className="flex flex-wrap items-center gap-2"
            >
              <input
                type="text"
                value={ledgerSearch}
                onChange={(e) => setLedgerSearch(e.target.value)}
                placeholder="搜团队 / 成员 / 个人 / 手机 / 邀请码"
                className="fos-input h-8 w-[240px] text-[12px]"
              />
              {ledgerSearch ? (
                <button
                  type="button"
                  onClick={() => {
                    setLedgerSearch('')
                    setTeamPage(1)
                    setPersonalPage(1)
                    setIssuerPage(1)
                    void loadConsumptionLedger({ q: '', teamPage: 1, personalPage: 1, issuerPage: 1 })
                  }}
                  className="fos-btn fos-btn-ghost fos-btn-sm"
                >
                  清空
                </button>
              ) : null}
              <button
                type="submit"
                disabled={ledgerLoading}
                className="fos-btn fos-btn-soft fos-btn-sm"
              >
                查询
              </button>
              <button
                type="button"
                className="fos-btn fos-btn-ghost fos-btn-sm"
                disabled={ledgerLoading}
                onClick={() => void loadConsumptionLedger()}
              >
                <AppIcon name="refresh" className={`h-3.5 w-3.5 ${ledgerLoading ? 'animate-spin' : ''}`} />刷新
              </button>
            </form>
          </div>

          {/* Tab 1: Teams (strictly B2B team owner + sub-members, paginated by team) */}
          {ledgerTab === 'teams' ? (
            <div className="space-y-3" data-testid="admin-ledger-teams-panel">
              <div className="nori-ledger-table-wrap">
                <table className="nori-ledger-table">
                  <thead>
                    <tr>
                      <th>团队 / 主账号</th>
                      <th>成员规模</th>
                      <th className="text-right">{LEDGER_RANGE_LABELS[ledgerRange]}团队消耗</th>
                      <th className="text-right">累计团队总消耗</th>
                      <th className="text-right">可用余额（主号 / 成员）</th>
                      <th className="text-right">累计充值</th>
                      <th className="text-right">最近活跃</th>
                      <th className="text-right">成员明细</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ledgerLoading ? (
                      <tr>
                        <td colSpan={8} className="py-8 text-center text-[var(--fos-text-3)]">正在汇总团队消耗账本…</td>
                      </tr>
                    ) : teamGroups.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="py-8 text-center text-[var(--fos-text-3)]">暂无匹配的团队消耗记录。</td>
                      </tr>
                    ) : (
                      teamGroups.map((team) => {
                        const isExpanded = expandedTeamIds[team.ownerUserId] ?? team.matchedByMember
                        const onlyActiveMembers = teamActiveMembersOnlyIds[team.ownerUserId] ?? false
                        const rawMembers = [
                          ...(team.owner ? [team.owner] : []),
                          ...team.members,
                        ]
                        const visibleMembers = onlyActiveMembers
                          ? rawMembers.filter((m) => (ledgerRange === 'all' ? m.totalConsumedCny > 0 : m.periodConsumedCny > 0))
                          : rawMembers

                        return (
                          <Fragment key={team.ownerUserId}>
                            <tr className="is-main-row">
                              <td>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-semibold text-[var(--fos-text-1)]">{team.teamDisplayName}</span>
                                  {team.ownerName !== team.teamDisplayName ? (
                                    <span className="nori-admin-pill">主号：{team.ownerName}</span>
                                  ) : null}
                                  {team.status !== 'active' ? (
                                    <span className="nori-admin-pill is-warn">{team.status}</span>
                                  ) : null}
                                </div>
                                <div className="mt-0.5 font-mono text-[11px] text-[var(--fos-text-3)]">
                                  {team.phoneMasked || team.ownerUserId.slice(0, 8)}
                                  {team.matchedByMember ? ' · 命中团队成员' : ''}
                                </div>
                              </td>
                              <td>
                                <div className="font-mono font-semibold text-[var(--fos-text-1)]">
                                  {team.totalAccounts} 人
                                  <span className="ml-1 text-[11px] font-normal text-[var(--fos-text-3)]">
                                    （1 主 + {team.memberCount} 成员）
                                  </span>
                                </div>
                                <div className="text-[11px] text-[var(--fos-text-3)]">
                                  有消耗 {team.activeConsumingAccounts} 人
                                  {team.seatLimit ? ` · 席位上限 ${team.seatLimit}` : ''}
                                </div>
                              </td>
                              <td className="text-right font-mono">
                                <div className={team.periodConsumedPoints > 0 ? 'font-semibold text-[var(--fos-info)]' : 'text-[var(--fos-text-3)]'}>
                                  {team.periodConsumedPoints.toLocaleString('zh-CN')} 积分
                                </div>
                                <div className="text-[11px] text-[var(--fos-text-3)]">
                                  ¥{team.periodConsumedCny.toFixed(2)} · 主 {team.ownerPeriodConsumedPoints.toLocaleString('zh-CN')} / 员 {team.membersPeriodConsumedPoints.toLocaleString('zh-CN')}
                                </div>
                              </td>
                              <td className="text-right font-mono">
                                <div className={team.totalConsumedPoints > 0 ? 'font-semibold text-[var(--fos-warning)]' : 'text-[var(--fos-text-3)]'}>
                                  {team.totalConsumedPoints.toLocaleString('zh-CN')} 积分
                                </div>
                                <div className="text-[11px] text-[var(--fos-text-3)]">
                                  ¥{team.totalConsumedCny.toFixed(2)} · {team.consumeTxCount} 笔
                                </div>
                              </td>
                              <td className="text-right font-mono">
                                <div className="font-semibold text-[var(--fos-text-1)]">
                                  {team.ownerRemainingPoints.toLocaleString('zh-CN')} 分
                                </div>
                                {team.membersRemainingPoints > 0 ? (
                                  <div className="text-[11px] text-[var(--fos-text-3)]">
                                    成员余 {team.membersRemainingPoints.toLocaleString('zh-CN')} 分
                                  </div>
                                ) : (
                                  <div className="text-[11px] text-[var(--fos-text-3)]">主账号池</div>
                                )}
                              </td>
                              <td className="text-right font-mono font-semibold text-[var(--fos-success)]">
                                ¥{team.totalPaidCny.toFixed(2)}
                              </td>
                              <td className="text-right font-mono text-[11px] text-[var(--fos-text-3)]">
                                {formatShortDateTime(team.lastActiveAt)}
                              </td>
                              <td className="text-right">
                                <button
                                  type="button"
                                  data-testid={`admin-ledger-expand-team-${team.ownerUserId}`}
                                  onClick={() => setExpandedTeamIds((prev) => ({ ...prev, [team.ownerUserId]: !isExpanded }))}
                                  className="fos-btn fos-btn-soft fos-btn-sm"
                                >
                                  <AppIcon name={isExpanded ? 'chevronDown' : 'chevronRight'} className="h-3.5 w-3.5" />
                                  <span>{isExpanded ? '收起' : `查看 ${team.totalAccounts} 人`}</span>
                                </button>
                              </td>
                            </tr>
                            {isExpanded ? (
                              <tr className="nori-ledger-subrow">
                                <td colSpan={8}>
                                  <div className="nori-ledger-subbox space-y-2.5">
                                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
                                      <div className="flex flex-wrap items-center gap-2 text-[var(--fos-text-2)]">
                                        <span className="font-semibold text-[var(--fos-text-1)]">
                                          「{team.teamDisplayName}」账号消耗拆解
                                        </span>
                                        <span className="font-mono text-[var(--fos-text-3)]">
                                          主号 ¥{team.ownerConsumedCny.toFixed(2)} + {team.memberCount} 名成员 ¥{team.membersConsumedCny.toFixed(2)} = ¥{team.totalConsumedCny.toFixed(2)}
                                        </span>
                                      </div>
                                      {rawMembers.length > 6 ? (
                                        <button
                                          type="button"
                                          onClick={() => setTeamActiveMembersOnlyIds((prev) => ({ ...prev, [team.ownerUserId]: !onlyActiveMembers }))}
                                          className={`nori-ledger-filter-btn !h-[24px] !text-[11px] ${onlyActiveMembers ? 'is-active' : ''}`}
                                        >
                                          {onlyActiveMembers ? '✓ ' : ''}仅看有消耗成员 ({team.activeConsumingAccounts}/{rawMembers.length})
                                        </button>
                                      ) : null}
                                    </div>

                                    {visibleMembers.length === 0 ? (
                                      <div className="rounded-lg border border-[var(--adm-hairline)] bg-[var(--adm-surface-1)] px-4 py-4 text-center text-[11.5px] text-[var(--fos-text-3)]">
                                        当前筛选下该团队暂无有消耗成员。
                                      </div>
                                    ) : (
                                      <div className="nori-ledger-subscroll">
                                        <table className="nori-ledger-subtable">
                                          <thead>
                                            <tr>
                                              <th>成员账号</th>
                                              <th>角色身份</th>
                                              <th className="text-right">{LEDGER_RANGE_LABELS[ledgerRange]}消耗</th>
                                              <th className="text-right">累计消耗</th>
                                              <th className="text-right">账户余分</th>
                                              <th className="text-right">最近活跃</th>
                                            </tr>
                                          </thead>
                                          <tbody>
                                            {visibleMembers.map((member) => (
                                              <tr key={member.userId}>
                                                <td>
                                                  <div className="flex items-center gap-1.5">
                                                    <span className="font-medium text-[var(--fos-text-1)]">{member.name}</span>
                                                    {member.isTeamOwner ? (
                                                      <span className="nori-admin-pill is-ok !h-[18px] !px-1.5 !text-[10px]">主账号</span>
                                                    ) : null}
                                                  </div>
                                                  <div className="font-mono text-[10.5px] text-[var(--fos-text-3)]">
                                                    {member.phoneMasked || member.userId.slice(0, 8)}
                                                  </div>
                                                </td>
                                                <td>
                                                  <span className="nori-admin-pill !h-[20px] !px-2 !text-[10.5px]">
                                                    {formatRoleLabel(member.role, member.accountLayer, member.roleLabel)}
                                                  </span>
                                                </td>
                                                <td className="text-right font-mono">
                                                  <span className={member.periodConsumedPoints > 0 ? 'font-semibold text-[var(--fos-info)]' : 'text-[var(--fos-text-3)]'}>
                                                    {member.periodConsumedPoints.toLocaleString('zh-CN')} 积分
                                                  </span>
                                                  <div className="text-[10px] text-[var(--fos-text-3)]">¥{member.periodConsumedCny.toFixed(2)}</div>
                                                </td>
                                                <td className="text-right font-mono">
                                                  <span className={member.totalConsumedPoints > 0 ? 'font-semibold text-[var(--fos-warning)]' : 'text-[var(--fos-text-3)]'}>
                                                    {member.totalConsumedPoints.toLocaleString('zh-CN')} 积分
                                                  </span>
                                                  <div className="text-[10px] text-[var(--fos-text-3)]">
                                                    ¥{member.totalConsumedCny.toFixed(2)} · {member.consumeTxCount} 笔
                                                  </div>
                                                </td>
                                                <td className="text-right font-mono text-[var(--fos-text-2)]">
                                                  {member.remainingPoints.toLocaleString('zh-CN')} 分
                                                </td>
                                                <td className="text-right font-mono text-[10.5px] text-[var(--fos-text-3)]">
                                                  {formatShortDateTime(member.lastActiveAt)}
                                                </td>
                                              </tr>
                                            ))}
                                          </tbody>
                                        </table>
                                      </div>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            ) : null}
                          </Fragment>
                        )
                      })
                    )}
                  </tbody>
                  {teamGroups.length > 0 ? (
                    <tfoot className="font-mono text-[12px]">
                      <tr>
                        <td colSpan={2}>
                          全部团队合计（{teamSummary.totalTeams} 个团队 · {teamSummary.totalAccounts} 账号）
                        </td>
                        <td className="text-right text-[var(--fos-info)]">
                          {teamSummary.periodConsumedPoints.toLocaleString('zh-CN')} 积分 (¥{teamSummary.periodConsumedCny.toFixed(2)})
                        </td>
                        <td className="text-right text-[var(--fos-warning)]">
                          {teamSummary.totalConsumedPoints.toLocaleString('zh-CN')} 积分 (¥{teamSummary.totalConsumedCny.toFixed(2)})
                        </td>
                        <td className="text-right text-[var(--fos-text-3)]">—</td>
                        <td className="text-right text-[var(--fos-success)]">¥{teamSummary.totalPaidCny.toFixed(2)}</td>
                        <td colSpan={2} />
                      </tr>
                    </tfoot>
                  ) : null}
                </table>
              </div>

              <LedgerPaginationBar
                pagination={teamPagination}
                loading={ledgerLoading}
                unitLabel="个团队"
                onPageChange={(nextPage) => {
                  setTeamPage(nextPage)
                  void loadConsumptionLedger({ teamPage: nextPage })
                }}
                onPageSizeChange={(nextSize) => {
                  setLedgerPageSize(nextSize)
                  setTeamPage(1)
                  setPersonalPage(1)
                  setIssuerPage(1)
                  void loadConsumptionLedger({ pageSize: nextSize, teamPage: 1, personalPage: 1, issuerPage: 1 })
                }}
              />
            </div>
          ) : ledgerTab === 'personal' ? (
            /* Tab 2: Personal C2C Accounts ONLY (no team accounts mixed in) */
            <div className="space-y-3" data-testid="admin-ledger-personal-panel">
              <div className="nori-ledger-table-wrap">
                <table className="nori-ledger-table">
                  <thead>
                    <tr>
                      <th>个人账号</th>
                      <th>邀请归属（开码人 / 注册码）</th>
                      <th className="text-right">{LEDGER_RANGE_LABELS[ledgerRange]}自身消耗</th>
                      <th className="text-right">累计自身消耗</th>
                      <th className="text-right">当前剩余积分</th>
                      <th className="text-right">累计实付充值</th>
                      <th className="text-right">最近活跃</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ledgerLoading ? (
                      <tr>
                        <td colSpan={7} className="py-8 text-center text-[var(--fos-text-3)]">正在加载个人账号消耗账本…</td>
                      </tr>
                    ) : personalRows.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="py-8 text-center text-[var(--fos-text-3)]">暂无匹配的个人用户消耗记录。</td>
                      </tr>
                    ) : (
                      personalRows.map((row) => (
                        <tr key={row.userId} className="is-main-row">
                          <td>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-semibold text-[var(--fos-text-1)]">{row.name}</span>
                              {row.inviteIssuerEnabled ? (
                                <span className="nori-admin-pill is-warn !h-[19px] !px-2 !text-[10px]">
                                  开码白名单
                                </span>
                              ) : null}
                            </div>
                            <div className="mt-0.5 font-mono text-[11px] text-[var(--fos-text-3)]">
                              {row.phoneMasked || row.userId.slice(0, 8)}
                            </div>
                          </td>
                          <td>
                            {row.invitedByName ? (
                              <div>
                                <div className="font-medium text-[var(--fos-info)]">
                                  学员 · 归属「{row.invitedByName}」{row.invitedByPhoneMasked ? ` (${row.invitedByPhoneMasked})` : ''}
                                </div>
                                {row.accessInviteCode ? (
                                  <div className="font-mono text-[11px] text-[var(--fos-text-3)]">码：{row.accessInviteCode}</div>
                                ) : null}
                              </div>
                            ) : row.accessInviteCode ? (
                              <div className="font-mono text-[11.5px] text-[var(--fos-text-2)]">官方码：{row.accessInviteCode}</div>
                            ) : (
                              <span className="text-[var(--fos-text-3)]">自主注册</span>
                            )}
                          </td>
                          <td className="text-right font-mono">
                            <div className={row.periodConsumedPoints > 0 ? 'font-semibold text-[var(--fos-info)]' : 'text-[var(--fos-text-3)]'}>
                              {row.periodConsumedPoints.toLocaleString('zh-CN')} 积分
                            </div>
                            <div className="text-[11px] text-[var(--fos-text-3)]">¥{row.periodConsumedCny.toFixed(2)}</div>
                          </td>
                          <td className="text-right font-mono">
                            <div className={row.totalConsumedPoints > 0 ? 'font-semibold text-[var(--fos-warning)]' : 'text-[var(--fos-text-3)]'}>
                              {row.totalConsumedPoints.toLocaleString('zh-CN')} 积分
                            </div>
                            <div className="text-[11px] text-[var(--fos-text-3)]">
                              ¥{row.totalConsumedCny.toFixed(2)} · {row.consumeTxCount} 笔
                            </div>
                          </td>
                          <td className="text-right font-mono text-[var(--fos-text-1)]">
                            {row.remainingPoints.toLocaleString('zh-CN')} 积分
                          </td>
                          <td className="text-right font-mono">
                            <div className="font-semibold text-[var(--fos-success)]">¥{row.totalPaidCny.toFixed(2)}</div>
                            {row.paidOrderCount > 0 ? (
                              <div className="text-[10.5px] text-[var(--fos-text-3)]">{row.paidOrderCount} 笔</div>
                            ) : null}
                          </td>
                          <td className="text-right font-mono text-[11px] text-[var(--fos-text-3)]">
                            {formatShortDateTime(row.lastActiveAt)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                  {personalRows.length > 0 ? (
                    <tfoot className="font-mono text-[12px]">
                      <tr>
                        <td colSpan={2}>
                          全部个人账号合计（{personalSummary.totalUsers} 户 · 有消耗 {personalSummary.activeUsers} 户）
                        </td>
                        <td className="text-right text-[var(--fos-info)]">
                          {personalSummary.periodConsumedPoints.toLocaleString('zh-CN')} 积分 (¥{personalSummary.periodConsumedCny.toFixed(2)})
                        </td>
                        <td className="text-right text-[var(--fos-warning)]">
                          {personalSummary.totalConsumedPoints.toLocaleString('zh-CN')} 积分 (¥{personalSummary.totalConsumedCny.toFixed(2)})
                        </td>
                        <td className="text-right text-[var(--fos-text-3)]">—</td>
                        <td className="text-right text-[var(--fos-success)]">
                          ¥{personalSummary.totalPaidCny.toFixed(2)}
                        </td>
                        <td />
                      </tr>
                    </tfoot>
                  ) : null}
                </table>
              </div>

              <LedgerPaginationBar
                pagination={personalPagination}
                loading={ledgerLoading}
                unitLabel="位个人用户"
                onPageChange={(nextPage) => {
                  setPersonalPage(nextPage)
                  void loadConsumptionLedger({ personalPage: nextPage })
                }}
                onPageSizeChange={(nextSize) => {
                  setLedgerPageSize(nextSize)
                  setTeamPage(1)
                  setPersonalPage(1)
                  setIssuerPage(1)
                  void loadConsumptionLedger({ pageSize: nextSize, teamPage: 1, personalPage: 1, issuerPage: 1 })
                }}
              />
            </div>
          ) : (
            /* Tab 3: Whitelisted Issuers & Each Invited Student's Consumption (Paginated) */
            <div className="space-y-3" data-testid="admin-ledger-issuers-panel">
              {issuerLedgerSummary ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--adm-hairline)] bg-[var(--adm-surface-2)] px-3.5 py-2 text-[12px] text-[var(--fos-text-2)]">
                  <span>
                    开码人 <strong className="text-[var(--fos-text-1)]">{issuerLedgerSummary.totalIssuers}</strong> 位（已开白 {issuerLedgerSummary.activeIssuers}）· 学员 <strong className="text-[var(--fos-text-1)]">{issuerLedgerSummary.totalStudents}</strong> 户
                  </span>
                  <span className="font-mono">
                    开码人自身累计 ¥{issuerLedgerSummary.ownConsumedCny.toFixed(2)} · 学员合计 {issuerLedgerSummary.studentsConsumedPoints.toLocaleString('zh-CN')} 分 (¥{issuerLedgerSummary.studentsConsumedCny.toFixed(2)})
                  </span>
                </div>
              ) : null}

              {ledgerLoading ? (
                <div className="nori-ledger-table-wrap px-4 py-8 text-center text-[12px] text-[var(--fos-text-3)]">
                  正在加载开码人与名下学员消耗明细…
                </div>
              ) : ledgerIssuers.length === 0 ? (
                <div className="nori-ledger-table-wrap px-4 py-8 text-center text-[12px] text-[var(--fos-text-3)]">
                  暂无匹配的开码白名单账号。
                </div>
              ) : (
                ledgerIssuers.map((issuer) => {
                  const students = issuer.students || []
                  const isCollapsed = collapsedIssuerIds[issuer.userId] ?? students.length === 0
                  return (
                    <div key={issuer.userId} className="nori-ledger-table-wrap">
                      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--adm-hairline)] bg-[var(--adm-surface-2)] px-4 py-3">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <button
                            type="button"
                            onClick={() => setCollapsedIssuerIds((prev) => ({ ...prev, [issuer.userId]: !isCollapsed }))}
                            className="fos-btn fos-btn-ghost fos-btn-xs"
                          >
                            <AppIcon name={isCollapsed ? 'chevronRight' : 'chevronDown'} className="h-3.5 w-3.5" />
                            <span>{students.length} 位学员</span>
                          </button>
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="font-semibold text-[var(--fos-text-1)]">{issuer.name}</span>
                              <span className="font-mono text-[11px] text-[var(--fos-text-3)]">
                                {issuer.phoneMasked || formatRoleLabel(issuer.role, issuer.accountLayer)}
                              </span>
                              <span className={`nori-admin-pill ${issuer.enabled ? 'is-ok' : ''}`}>
                                {issuer.enabled ? '已开白' : '已关白'}
                              </span>
                            </div>
                            <div className="mt-0.5 text-[11px] text-[var(--fos-text-3)]">
                              已发码 {issuer.issuedCount} / {issuer.quota === null ? '不限' : issuer.quota} · 默认赠分 +{issuer.bonusPoints} 分
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-4 text-right font-mono text-[12px]">
                          <div>
                            <div className="text-[10px] text-[var(--fos-text-3)]">本人账号消耗</div>
                            <div className="font-semibold text-[var(--fos-text-1)]">
                              {(issuer.ownConsumedPoints ?? 0).toLocaleString('zh-CN')} 积分
                              <span className="ml-1 text-[11px] font-normal text-[var(--fos-text-3)]">
                                (¥{(issuer.ownConsumedCny ?? 0).toFixed(2)})
                              </span>
                            </div>
                          </div>
                          <div>
                            <div className="text-[10px] text-[var(--fos-text-3)]">名下学员总消耗（{issuer.redeemedCount} 户）</div>
                            <div className="font-semibold text-[var(--fos-warning)]">
                              {issuer.totalConsumedPoints.toLocaleString('zh-CN')} 积分
                              <span className="ml-1 text-[11px] font-normal text-[var(--fos-text-3)]">
                                (¥{issuer.totalConsumedCny.toFixed(2)})
                              </span>
                            </div>
                          </div>
                          <div>
                            <div className="text-[10px] text-[var(--fos-text-3)]">名下学员累计充值</div>
                            <div className="font-semibold text-[var(--fos-success)]">¥{issuer.totalPaidCny.toFixed(2)}</div>
                          </div>
                        </div>
                      </div>

                      {!isCollapsed ? (
                        students.length === 0 ? (
                          <div className="px-4 py-4 text-[12px] text-[var(--fos-text-3)]">
                            该开码账号名下暂无已核销注册的学员。
                          </div>
                        ) : (() => {
                          const filteredStudents = students.filter((st) => matchesStudentAccessFilter(st, studentAccessFilter))
                          return (
                            <div className="p-3">
                              {renderStudentAccessFilterBar(students)}
                              <div className="overflow-x-auto">
                                <table className="nori-ledger-table">
                                  <thead>
                                    <tr>
                                      <th>学员账号</th>
                                      <th>核销邀请码 / 备注</th>
                                      <th>使用期限</th>
                                      <th>核销时间</th>
                                      <th className="text-right">{LEDGER_RANGE_LABELS[ledgerRange]}消耗</th>
                                      <th className="text-right">学员累计消耗</th>
                                      <th className="text-right">学员剩余积分</th>
                                      <th className="text-right">学员累计充值</th>
                                      <th className="text-right">操作</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {filteredStudents.length === 0 ? (
                                      <tr>
                                        <td colSpan={9} className="py-4 text-center text-[12px] text-[var(--fos-text-3)]">
                                          当前使用期限筛选下暂无学员。
                                        </td>
                                      </tr>
                                    ) : filteredStudents.map((st) => {
                                      const stMeta = resolveStudentAccessMeta(st)
                                      return (
                                        <tr key={st.redemptionId || `${st.codeId}:${st.userId}`} className="is-main-row">
                                          <td>
                                            <div className="font-medium text-[var(--fos-text-1)]">{st.name}</div>
                                            <div className="font-mono text-[11px] text-[var(--fos-text-3)]">{st.phoneMasked || st.userId.slice(0, 8)}</div>
                                          </td>
                                          <td>
                                            <code className="font-mono text-[12px] text-[var(--fos-info)]">{st.code}</code>
                                            {st.label ? <div className="text-[11px] text-[var(--fos-text-3)]">{st.label}</div> : null}
                                          </td>
                                          <td>
                                            <span className={`inline-flex rounded-full border px-1.5 py-0.5 text-[10.5px] font-medium ${stMeta.badgeClass}`}>
                                              {stMeta.badgeText}
                                            </span>
                                            <div className="mt-0.5 font-mono text-[10px] text-[var(--fos-text-3)]">{stMeta.detailText}</div>
                                          </td>
                                          <td className="font-mono text-[11px] text-[var(--fos-text-3)]">
                                            {formatShortDateTime(st.redeemedAt)}
                                          </td>
                                          <td className="text-right font-mono text-[var(--fos-info)]">
                                            {st.periodConsumedPoints.toLocaleString('zh-CN')} 积分
                                            <div className="text-[10px] text-[var(--fos-text-3)]">¥{st.periodConsumedCny.toFixed(2)}</div>
                                          </td>
                                          <td className="text-right font-mono font-semibold text-[var(--fos-warning)]">
                                            {st.totalConsumedPoints.toLocaleString('zh-CN')} 积分
                                            <div className="text-[10px] font-normal text-[var(--fos-text-3)]">¥{st.totalConsumedCny.toFixed(2)}</div>
                                          </td>
                                          <td className="text-right font-mono text-[var(--fos-text-2)]">
                                            {st.remainingPoints.toLocaleString('zh-CN')} 积分
                                          </td>
                                          <td className="text-right font-mono text-[var(--fos-success)]">
                                            ¥{st.totalPaidCny.toFixed(2)}
                                          </td>
                                          <td className="text-right">
                                            <button
                                              type="button"
                                              data-testid={`admin-ledger-student-expiry-btn-${st.userId}`}
                                              onClick={() => openStudentExpiryModal(st)}
                                              className="fos-btn fos-btn-ghost fos-btn-sm text-sky-300"
                                            >
                                              使用期限
                                            </button>
                                          </td>
                                        </tr>
                                      )
                                    })}
                                  </tbody>
                                  <tfoot className="font-mono text-[12px]">
                                    <tr>
                                      <td colSpan={4}>
                                        「{issuer.name}」名下 {students.length} 位学员总消耗合计
                                      </td>
                                      <td className="text-right text-[var(--fos-info)]">
                                        {(issuer.periodConsumedPoints ?? 0).toLocaleString('zh-CN')} 积分 (¥{(issuer.periodConsumedCny ?? 0).toFixed(2)})
                                      </td>
                                      <td className="text-right text-[var(--fos-warning)]">
                                        {issuer.totalConsumedPoints.toLocaleString('zh-CN')} 积分 (¥{issuer.totalConsumedCny.toFixed(2)})
                                      </td>
                                      <td className="text-right text-[var(--fos-text-3)]">—</td>
                                      <td className="text-right text-[var(--fos-success)]">
                                        ¥{issuer.totalPaidCny.toFixed(2)}
                                      </td>
                                      <td />
                                    </tr>
                                  </tfoot>
                                </table>
                              </div>
                            </div>
                          )
                        })()
                      ) : null}
                    </div>
                  )
                })
              )}

              <LedgerPaginationBar
                pagination={issuerPagination}
                loading={ledgerLoading}
                unitLabel="位开码人"
                onPageChange={(nextPage) => {
                  setIssuerPage(nextPage)
                  void loadConsumptionLedger({ issuerPage: nextPage })
                }}
                onPageSizeChange={(nextSize) => {
                  setLedgerPageSize(nextSize)
                  setTeamPage(1)
                  setPersonalPage(1)
                  setIssuerPage(1)
                  void loadConsumptionLedger({ pageSize: nextSize, teamPage: 1, personalPage: 1, issuerPage: 1 })
                }}
              />
            </div>
          )}
        </div>
      </section>

      {/* 1) Whitelist Invite Issuers Panel */}
      <section className="nori-admin-panel" data-testid="admin-invite-issuers-card">
        <div className="nori-admin-panel-head">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <ShieldCheck size={16} className="text-[#e6c687]" aria-hidden="true" />
              <h2>邀请码分发白名单（开白管理）</h2>
              <span className="nori-admin-pill">已开白 {issuerSummary.activeIssuers} 人</span>
              <span className="nori-admin-pill">名下已注册 {issuerSummary.totalRedeemed} 户</span>
              <span className="nori-admin-pill">名下累计消耗 ¥{issuerSummary.totalConsumedCny.toFixed(2)}</span>
            </div>
            <p>
              仅在此处开白的账号，才可在用户端（/zh/invites）使用「1 枚固定可复用邀请码」（支持设置有效期与启停）并查看名下每个受邀注册账户的消耗与充值统计；未开白账号零入口且无法分发解锁码。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={issuerSearch}
              onChange={(e) => setIssuerSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void loadIssuers(issuerSearch)
              }}
              placeholder="搜索用户名 / 手机号"
              className="fos-input h-8 w-[180px] text-[12px]"
            />
            <button
              type="button"
              className="fos-btn fos-btn-ghost fos-btn-sm"
              disabled={issuersLoading}
              onClick={() => void loadIssuers(issuerSearch)}
            >
              <AppIcon name="refresh" className="h-3.5 w-3.5" />刷新
            </button>
          </div>
        </div>

        <div className="nori-admin-panel-body space-y-4">
          {error ? <AdminAlert tone="error" onDismiss={() => setError('')}>{error}</AdminAlert> : null}
          {notice ? <AdminAlert tone="success" onDismiss={() => setNotice('')}>{notice}</AdminAlert> : null}

          <form onSubmit={(e) => void handleGrantIssuer(e)} className="grid gap-3 md:grid-cols-12">
            <label className="space-y-1 text-[12px] md:col-span-3">
              <span className="text-white/70">手机号（11位）或用户名</span>
              <input
                type="text"
                value={identifierInput}
                onChange={(e) => setIdentifierInput(e.target.value)}
                disabled={issuerSaving}
                placeholder="如 17601426829 或 创作者_8A1F"
                className="fos-input w-full"
                data-testid="admin-whitelist-identifier-input"
              />
            </label>
            <label className="space-y-1 text-[12px] md:col-span-2">
              <span className="text-white/70">发码总配额（留空=不限）</span>
              <input
                type="number"
                min={1}
                max={100000}
                value={quotaInput}
                onChange={(e) => setQuotaInput(e.target.value)}
                disabled={issuerSaving}
                placeholder="如 100 或留空"
                className="fos-input w-full font-mono"
              />
            </label>
            <label className="space-y-1 text-[12px] md:col-span-2">
              <span className="text-white/70">单码默认赠分（积分）</span>
              <input
                type="number"
                min={0}
                max={100000}
                value={issuerBonusInput}
                onChange={(e) => setIssuerBonusInput(e.target.value)}
                disabled={issuerSaving}
                className="fos-input w-full font-mono"
              />
            </label>
            <label className="space-y-1 text-[12px] md:col-span-3">
              <span className="text-white/70">新学员单人试用期限</span>
              <select
                aria-label="开白默认单人试用期限"
                value={issuerTrialPreset}
                onChange={(e) => setIssuerTrialPreset(e.target.value as Exclude<TrialDurationPresetKey, 'custom'>)}
                disabled={issuerSaving}
                className="fos-input w-full text-[12px]"
              >
                <option value="keep">不更改 / 默认永久</option>
                <option value="permanent">单人永久有效</option>
                <option value="24h">单人试用 24小时</option>
                <option value="3d">单人试用 3天</option>
                <option value="7d">单人试用 7天</option>
                <option value="30d">单人试用 30天</option>
              </select>
            </label>
            <div className="flex items-end md:col-span-2">
              <button
                type="submit"
                disabled={issuerSaving}
                className="fos-btn fos-btn-primary fos-btn-sm w-full justify-center"
                data-testid="admin-whitelist-grant-btn"
              >
                <Plus size={14} aria-hidden="true" />
                <span>{issuerSaving ? '处理中…' : '开白 / 更新'}</span>
              </button>
            </div>
          </form>

          {editingCode?.source === 'issuers' ? renderAccessCodeEditForm('编辑固定码') : null}

          <div className="overflow-x-auto rounded-xl border border-white/10">
            <table className="w-full text-left text-[12px]">
              <thead className="border-b border-white/10 bg-white/[0.03] text-white/60">
                <tr>
                  <th className="px-3.5 py-2.5 font-medium">账号</th>
                  <th className="px-3.5 py-2.5 font-medium">白名单状态</th>
                  <th className="px-3.5 py-2.5 font-medium">已发 / 配额</th>
                  <th className="px-3.5 py-2.5 font-medium">本人账号消耗</th>
                  <th className="px-3.5 py-2.5 font-medium">名下学员数</th>
                  <th className="px-3.5 py-2.5 font-medium">名下学员总消耗</th>
                  <th className="px-3.5 py-2.5 font-medium">学员累计充值</th>
                  <th className="px-3.5 py-2.5 font-medium text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {issuersLoading ? (
                  <tr>
                    <td colSpan={8} className="px-3.5 py-6 text-center text-white/50">加载中…</td>
                  </tr>
                ) : issuers.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-3.5 py-6 text-center text-white/50">
                      暂无已开白账号，输入上方手机号或用户名即可一键开白。
                    </td>
                  </tr>
                ) : (
                  issuers.map((row) => {
                    const students = row.students || []
                    const isExpanded = Boolean(expandedWhitelistIssuerIds[row.userId])
                    return (
                      <Fragment key={row.userId}>
                        <tr className="hover:bg-white/[0.02]">
                          <td className="px-3.5 py-2.5">
                            <div className="font-semibold text-white">{row.name}</div>
                            <div className="font-mono text-[11px] text-white/45">{row.phoneMasked || row.role}</div>
                            {row.fixedCode ? (
                              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                                <code className="rounded border border-[#e6c687]/35 bg-[#e6c687]/10 px-1.5 py-0.5 font-mono font-semibold text-[#f3d99f]">
                                  {row.fixedCode.code}
                                </code>
                                <button
                                  type="button"
                                  onClick={() => void handleCopy({ id: row.fixedCode!.id, code: row.fixedCode!.code })}
                                  className="rounded border border-white/15 px-1.5 py-0.5 text-[10px] text-white/70 hover:text-white"
                                >
                                  {copiedId === row.fixedCode.id ? '已复制' : '复制码'}
                                </button>
                                <span className="text-[10px] text-white/55">
                                  {row.fixedCode.status !== 'active'
                                    ? '已停用'
                                    : row.fixedCode.expiresAt
                                      ? `至 ${formatShortDateTime(row.fixedCode.expiresAt)}`
                                      : '永久有效'}
                                </span>
                                <span className="rounded border border-sky-400/25 bg-sky-500/10 px-1.5 py-0.5 text-[10px] text-sky-200">
                                  {formatTrialDurationLabel(row.fixedCode.trialDurationHours)}
                                </span>
                              </div>
                            ) : null}
                          </td>
                          <td className="px-3.5 py-2.5">
                            <span
                              className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] ${
                                row.enabled
                                  ? 'border-emerald-400/30 bg-emerald-500/10 text-emerald-300'
                                  : 'border-white/15 bg-white/5 text-white/50'
                              }`}
                            >
                              {row.enabled ? '已开白' : '已关白'}
                            </span>
                          </td>
                          <td className="px-3.5 py-2.5 font-mono text-white/85">
                            {row.issuedCount} / {row.quota === null ? '不限' : row.quota}
                            <span className="ml-1.5 text-[10px] text-white/45">(+{row.bonusPoints}分)</span>
                          </td>
                          <td className="px-3.5 py-2.5">
                            <div className="font-mono font-semibold text-white/85">¥{(row.ownConsumedCny ?? 0).toFixed(2)}</div>
                            <div className="font-mono text-[11px] text-white/45">{(row.ownConsumedPoints ?? 0).toLocaleString('zh-CN')} 分</div>
                          </td>
                          <td className="px-3.5 py-2.5 font-mono text-white/85">
                            {row.redeemedCount > 0 ? (
                              <button
                                type="button"
                                data-testid={`admin-whitelist-expand-students-${row.userId}`}
                                onClick={() => setExpandedWhitelistIssuerIds((prev) => ({ ...prev, [row.userId]: !isExpanded }))}
                                className="inline-flex items-center gap-1 rounded-md border border-sky-400/30 bg-sky-500/10 px-2 py-0.5 text-[11px] text-sky-200 hover:bg-sky-500/20"
                              >
                                <span>{row.redeemedCount} 户</span>
                                <AppIcon name={isExpanded ? 'chevronUp' : 'chevronDown'} className="h-3 w-3" />
                              </button>
                            ) : (
                              <span>0 户</span>
                            )}
                          </td>
                          <td className="px-3.5 py-2.5">
                            <div className="font-mono font-semibold text-amber-200">¥{row.totalConsumedCny.toFixed(2)}</div>
                            <div className="font-mono text-[11px] text-white/45">{row.totalConsumedPoints.toLocaleString('zh-CN')} 分</div>
                          </td>
                          <td className="px-3.5 py-2.5 font-mono text-emerald-300">¥{row.totalPaidCny.toFixed(2)}</td>
                          <td className="px-3.5 py-2.5 text-right">
                            <div className="inline-flex flex-wrap justify-end gap-1.5">
                              {row.fixedCode ? (
                                <>
                                  <button
                                    type="button"
                                    disabled={togglingId === row.fixedCode.id}
                                    onClick={() => void handleToggleFixedCodeStatus(row.fixedCode!)}
                                    className="fos-btn fos-btn-ghost fos-btn-sm"
                                  >
                                    {row.fixedCode.status === 'active' ? '停用码' : '启用码'}
                                  </button>
                                  <button
                                    type="button"
                                    data-testid={`admin-edit-issuer-code-btn-${row.fixedCode.id}`}
                                    onClick={() => startEditAccessCode(row.fixedCode!, 'issuers')}
                                    className="fos-btn fos-btn-ghost fos-btn-sm"
                                  >
                                    改有效期 / 试用
                                  </button>
                                </>
                              ) : null}
                              <button
                                type="button"
                                onClick={() => handleEditIssuerQuota(row)}
                                className="fos-btn fos-btn-ghost fos-btn-sm"
                              >
                                调配额
                              </button>
                              <button
                                type="button"
                                disabled={togglingIssuerId === row.userId}
                                onClick={() => void handleToggleIssuer(row, false)}
                                className="fos-btn fos-btn-ghost fos-btn-sm"
                              >
                                {row.enabled ? '关白' : '重开'}
                              </button>
                              {row.enabled ? (
                                <button
                                  type="button"
                                  disabled={togglingIssuerId === row.userId}
                                  onClick={() => void handleToggleIssuer(row, true)}
                                  className="fos-btn fos-btn-ghost fos-btn-sm text-rose-300"
                                  title="关闭白名单并作废其尚未核销的全部邀请码"
                                >
                                  关白并作废余码
                                </button>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                        {isExpanded && students.length > 0 ? (() => {
                          const filteredStudents = students.filter((st) => matchesStudentAccessFilter(st, studentAccessFilter))
                          return (
                            <tr className="bg-white/[0.02]">
                              <td colSpan={8} className="px-4 py-3">
                                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                                  <span className="text-[11px] font-semibold text-white/65">
                                    「{row.name}」名下学员消耗与使用期限（共 {students.length} 户，不含本人消耗）
                                  </span>
                                </div>
                                {renderStudentAccessFilterBar(students)}
                                <div className="grid gap-1.5">
                                  {filteredStudents.length === 0 ? (
                                    <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-3 py-3 text-center text-[11px] text-white/45">
                                      当前使用期限筛选下暂无学员。
                                    </div>
                                  ) : filteredStudents.map((st) => {
                                    const stMeta = resolveStudentAccessMeta(st)
                                    return (
                                      <div
                                        key={st.redemptionId || `${st.codeId}:${st.userId}`}
                                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/[0.06] bg-white/[0.02] px-3 py-1.5 text-[11px]"
                                      >
                                        <div className="flex flex-wrap items-center gap-2">
                                          <span className="font-medium text-white">{st.name}</span>
                                          <span className="font-mono text-white/45">{st.phoneMasked || st.userId.slice(0, 8)}</span>
                                          <code className="rounded bg-white/[0.05] px-1.5 py-0.5 font-mono text-sky-200">{st.code}</code>
                                          {st.label ? <span className="text-white/45">{st.label}</span> : null}
                                          <span className={`inline-flex rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${stMeta.badgeClass}`}>
                                            {stMeta.badgeText}
                                          </span>
                                          <span className="font-mono text-[10px] text-white/45">{stMeta.detailText}</span>
                                        </div>
                                        <div className="flex flex-wrap items-center gap-3 font-mono">
                                          <span className="text-amber-200">
                                            消耗 {st.totalConsumedPoints.toLocaleString('zh-CN')} 积分 (¥{st.totalConsumedCny.toFixed(2)})
                                          </span>
                                          <span className="text-white/60">
                                            剩余 {st.remainingPoints.toLocaleString('zh-CN')} 分
                                          </span>
                                          <span className="text-emerald-300">充值 ¥{st.totalPaidCny.toFixed(2)}</span>
                                          <button
                                            type="button"
                                            data-testid={`admin-student-expiry-btn-${st.userId}`}
                                            onClick={() => openStudentExpiryModal(st)}
                                            className="fos-btn fos-btn-ghost fos-btn-sm text-sky-300"
                                          >
                                            使用期限
                                          </button>
                                        </div>
                                      </div>
                                    )
                                  })}
                                </div>
                              </td>
                            </tr>
                          )
                        })() : null}
                      </Fragment>
                    )
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* 2) Platform Official & Whitelisted Access Codes Overview (split into two sections) */}
      <section className="nori-admin-panel" data-testid="admin-access-codes-card">
        <div className="nori-admin-panel-head">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2>全站唯一邀请码总览（解锁 ¥980 弹窗）</h2>
              <span className="nori-admin-pill">平台 Admin {platformSummary.totalCodes} 枚</span>
              <span className="nori-admin-pill">开白客户 {whitelistedSummary.totalCodes} 枚</span>
              <span className="nori-admin-pill">全站累计激活 {summary.totalRedemptions} 人</span>
            </div>
            <p>
              全站仅认平台 Admin 生成的官方唯一码与开白客户分发的唯一邀请码解锁 ¥980 准入弹窗（默认一码一户 `maxUses = 1`），按生成来源分开展示。
            </p>
          </div>
          <button
            type="button"
            className="fos-btn fos-btn-ghost fos-btn-sm"
            disabled={loading}
            onClick={() => void loadCodes()}
          >
            <AppIcon name="refresh" className="h-3.5 w-3.5" />刷新
          </button>
        </div>

        <div className="nori-admin-panel-body space-y-6">
          <form onSubmit={(e) => void handleCreate(e)} className="grid gap-3 md:grid-cols-12">
            <label className="space-y-1 text-[12px] md:col-span-2">
              <span className="text-white/70">自定义码（留空自动生成）</span>
              <input
                type="text"
                value={customCode}
                onChange={(e) => setCustomCode(e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32))}
                disabled={creating}
                placeholder="如 VIP980"
                className="fos-input w-full font-mono"
              />
            </label>
            <label className="space-y-1 text-[12px] md:col-span-2">
              <span className="text-white/70">批次备注（选填）</span>
              <input
                type="text"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                disabled={creating}
                placeholder="如：种子客户第一批"
                className="fos-input w-full"
              />
            </label>
            <label className="space-y-1 text-[12px] md:col-span-2">
              <span className="text-white/70">可用次数（1=一码一户）</span>
              <input
                type="number"
                min={0}
                max={100000}
                value={maxUses}
                onChange={(e) => setMaxUses(e.target.value)}
                disabled={creating}
                className="fos-input w-full font-mono"
              />
            </label>
            <label className="space-y-1 text-[12px] md:col-span-1">
              <span className="text-white/70">赠分</span>
              <input
                type="number"
                min={0}
                max={100000}
                value={bonusPoints}
                onChange={(e) => setBonusPoints(e.target.value)}
                disabled={creating}
                className="fos-input w-full font-mono"
              />
            </label>
            <label className="space-y-1 text-[12px] md:col-span-3">
              <span className="text-white/70">被邀请人单人试用期限</span>
              <div className="flex items-center gap-1.5">
                <select
                  aria-label="创建官方码单人试用期限"
                  data-testid="admin-create-trial-preset-select"
                  value={createTrialPreset}
                  onChange={(e) => setCreateTrialPreset(e.target.value as Exclude<TrialDurationPresetKey, 'keep'>)}
                  disabled={creating}
                  className="fos-input flex-1 text-[12px]"
                >
                  <option value="permanent">永久有效</option>
                  <option value="24h">24小时</option>
                  <option value="3d">3天</option>
                  <option value="7d">7天</option>
                  <option value="30d">30天</option>
                  <option value="custom">自定义天数</option>
                </select>
                {createTrialPreset === 'custom' ? (
                  <input
                    type="number"
                    min={1}
                    max={3650}
                    value={createTrialCustomDays}
                    onChange={(e) => setCreateTrialCustomDays(e.target.value)}
                    disabled={creating}
                    placeholder="天数"
                    aria-label="创建官方码单人试用天数"
                    data-testid="admin-create-trial-custom-days-input"
                    className="fos-input w-[78px] font-mono text-[12px]"
                  />
                ) : null}
              </div>
            </label>
            <div className="flex items-end md:col-span-2">
              <button
                type="submit"
                disabled={creating}
                className="fos-btn fos-btn-primary fos-btn-sm w-full justify-center"
                data-testid="admin-create-access-code-btn"
              >
                <Plus size={14} aria-hidden="true" />
                <span>{creating ? '生成中…' : '生成官方码'}</span>
              </button>
            </div>
          </form>

          {(() => {
            const normalizedFilter = whitelistedSearch.trim().toLowerCase()
            const filteredWhitelistedCodes = normalizedFilter
              ? whitelistedCodes.filter((row) =>
                  [row.code, row.label, row.issuerName, row.issuerPhoneMasked, row.redeemedByName, row.redeemedByPhoneMasked]
                    .some((field) => field && field.toLowerCase().includes(normalizedFilter)),
                )
              : whitelistedCodes

            const renderCodeTable = (
              rows: AccessInviteCodeRow[],
              mode: 'platform' | 'whitelisted',
              emptyMessage: string,
            ) => (
              <div className="overflow-x-auto rounded-xl border border-white/10">
                <table className="w-full text-left text-[12px]">
                  <thead className="border-b border-white/10 bg-white/[0.03] text-white/60">
                    <tr>
                      <th className="px-3.5 py-2.5 font-medium">邀请码</th>
                      <th className="px-3.5 py-2.5 font-medium">
                        {mode === 'platform' ? '生成方式 / 创建人' : '开白客户'}
                      </th>
                      <th className="px-3.5 py-2.5 font-medium">备注</th>
                      <th className="px-3.5 py-2.5 font-medium">已激活 / 上限</th>
                      <th className="px-3.5 py-2.5 font-medium">单人试用期限</th>
                      <th className="px-3.5 py-2.5 font-medium">解锁赠分</th>
                      <th className="px-3.5 py-2.5 font-medium">状态</th>
                      <th className="px-3.5 py-2.5 font-medium text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.06]">
                    {loading ? (
                      <tr>
                        <td colSpan={8} className="px-3.5 py-6 text-center text-white/50">
                          加载中…
                        </td>
                      </tr>
                    ) : rows.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="px-3.5 py-6 text-center text-white/50">
                          {emptyMessage}
                        </td>
                      </tr>
                    ) : (
                      rows.map((row) => {
                        const isRedeemed = !row.fixedOwnerUserId && (row.status === 'redeemed' || Boolean(row.maxUses === 1 && row.redeemedByUserId))
                        const exhausted = row.maxUses > 0 && row.usedCount >= row.maxUses
                        const expired = Boolean(row.expiresAt && new Date(row.expiresAt).getTime() <= Date.now())
                        const statusText = isRedeemed
                          ? '已核销'
                          : row.status !== 'active'
                            ? '已停用'
                            : expired
                              ? '已过期'
                              : exhausted
                                ? '已用完'
                                : '生效中'
                        const statusCls =
                          statusText === '生效中'
                            ? 'border-emerald-400/30 bg-emerald-500/10 text-emerald-300'
                            : statusText === '已核销'
                              ? 'border-sky-400/30 bg-sky-500/10 text-sky-300'
                              : 'border-white/15 bg-white/5 text-white/50'

                        return (
                          <tr key={row.id} className="hover:bg-white/[0.02]">
                            <td className="px-3.5 py-2.5">
                              <div className="flex items-center gap-2">
                                <KeyRound size={13} className="text-[#e6c687]" aria-hidden="true" />
                                <code className="font-mono text-[13px] font-semibold text-white">{row.code}</code>
                                <button
                                  type="button"
                                  onClick={() => void handleCopy(row)}
                                  className="inline-flex items-center gap-1 rounded border border-white/10 px-1.5 py-0.5 text-[11px] text-white/65 hover:border-white/25 hover:text-white"
                                >
                                  <Copy size={11} aria-hidden="true" />
                                  <span>{copiedId === row.id ? '已复制' : '复制'}</span>
                                </button>
                              </div>
                            </td>
                            <td className="px-3.5 py-2.5">
                              {mode === 'platform' ? (
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="rounded border border-amber-400/25 bg-amber-500/10 px-1.5 py-0.5 text-[11px] text-amber-200">
                                    平台 Admin
                                  </span>
                                  {row.createdByName ? (
                                    <span className="text-[11px] text-white/55">{row.createdByName}</span>
                                  ) : null}
                                </div>
                              ) : (
                                <div className="space-y-0.5">
                                  <div className="text-white/90">
                                    {row.issuerName || (row.issuerUserId ? `用户 ${row.issuerUserId.slice(0, 8)}` : '开白客户')}
                                  </div>
                                  {row.issuerPhoneMasked ? (
                                    <div className="font-mono text-[11px] text-white/45">{row.issuerPhoneMasked}</div>
                                  ) : null}
                                </div>
                              )}
                            </td>
                            <td className="px-3.5 py-2.5 text-white/70">{row.label || '—'}</td>
                            <td className="px-3.5 py-2.5">
                              <div className="font-mono text-white/85">
                                {row.usedCount} / {row.maxUses === 0 ? '不限' : row.maxUses}
                              </div>
                              <div className="text-[10.5px] text-white/50">
                                {row.expiresAt ? `至 ${formatShortDateTime(row.expiresAt)}` : '永久有效'}
                              </div>
                              {row.redeemedByName || row.redeemedByPhoneMasked ? (
                                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-white/45">
                                  <span>
                                    核销：{row.redeemedByName || '—'}
                                    {row.redeemedByPhoneMasked ? `（${row.redeemedByPhoneMasked}）` : ''}
                                  </span>
                                  {row.redeemedByAccessStatus ? (() => {
                                    const redeemedMeta = resolveStudentAccessMeta({
                                      accessStatus: row.redeemedByAccessStatus,
                                      accessExpiresAt: row.redeemedByAccessExpiresAt ?? null,
                                      membershipTier: row.redeemedByMembershipTier ?? undefined,
                                    })
                                    return (
                                      <span className={`inline-flex rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${redeemedMeta.badgeClass}`}>
                                        {redeemedMeta.badgeText}
                                      </span>
                                    )
                                  })() : null}
                                </div>
                              ) : null}
                            </td>
                            <td className="px-3.5 py-2.5">
                              <span
                                className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                                  row.trialDurationHours != null && row.trialDurationHours > 0
                                    ? 'border-sky-400/30 bg-sky-500/10 text-sky-200'
                                    : 'border-emerald-400/30 bg-emerald-500/10 text-emerald-300'
                                }`}
                              >
                                {formatTrialDurationLabel(row.trialDurationHours)}
                              </span>
                            </td>
                            <td className="px-3.5 py-2.5 font-mono text-emerald-300">+{row.bonusPoints} 积分</td>
                            <td className="px-3.5 py-2.5">
                              <span className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] ${statusCls}`}>
                                {statusText}
                              </span>
                            </td>
                            <td className="px-3.5 py-2.5 text-right">
                              {isRedeemed ? (
                                row.redeemedByUserId ? (
                                  <button
                                    type="button"
                                    onClick={() => openStudentExpiryModal({
                                      userId: row.redeemedByUserId!,
                                      name: row.redeemedByName || `用户 ${row.redeemedByUserId!.slice(0, 8)}`,
                                      phoneMasked: row.redeemedByPhoneMasked ?? null,
                                      accessExpiresAt: row.redeemedByAccessExpiresAt ?? null,
                                      accessStatus: row.redeemedByAccessStatus ?? undefined,
                                      membershipTier: row.redeemedByMembershipTier ?? undefined,
                                    })}
                                    className="fos-btn fos-btn-ghost fos-btn-sm text-sky-300"
                                  >
                                    使用期限
                                  </button>
                                ) : (
                                  <span className="text-[11px] text-white/40">已绑定账户</span>
                                )
                              ) : (
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => startEditAccessCode(row)}
                                    className="fos-btn fos-btn-ghost fos-btn-sm"
                                  >
                                    编辑
                                  </button>
                                  <button
                                    type="button"
                                    disabled={togglingId === row.id}
                                    onClick={() => void handleToggleStatus(row)}
                                    className="fos-btn fos-btn-ghost fos-btn-sm"
                                  >
                                    {row.status === 'active' ? '停用' : '启用'}
                                  </button>
                                </div>
                              )}
                            </td>
                          </tr>
                        )
                      })
                    )}
                  </tbody>
                </table>
              </div>
            )

            return (
              <div className="space-y-6">
                {editingCode?.source === 'codes' ? renderAccessCodeEditForm('编辑准入码') : null}
                {/* Part 1: Platform Admin Generated Codes */}
                <div className="space-y-3" data-testid="admin-access-codes-platform-section">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-[13px] font-semibold text-white">一、平台 Admin 生成的唯一邀请码</h3>
                      <span className="nori-admin-pill">共 {platformSummary.totalCodes} 枚</span>
                      <span className="nori-admin-pill">生效 {platformSummary.activeCodes} 枚</span>
                      <span className="nori-admin-pill">激活 {platformSummary.totalRedemptions} 人</span>
                    </div>
                    <span className="text-[11px] text-white/45">由后台管理员通过上方表单生成，可配置可用次数与解锁赠分</span>
                  </div>
                  {renderCodeTable(
                    platformCodes,
                    'platform',
                    '暂无平台 Admin 生成的唯一邀请码，可通过上方表单生成官方码。',
                  )}
                </div>

                {/* Part 2: Whitelisted Customer Generated Codes */}
                <div className="space-y-3 border-t border-white/10 pt-5" data-testid="admin-access-codes-whitelisted-section">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-[13px] font-semibold text-white">二、开白客户生成的唯一邀请码</h3>
                      <span className="nori-admin-pill">共 {whitelistedSummary.totalCodes} 枚</span>
                      <span className="nori-admin-pill">生效 {whitelistedSummary.activeCodes} 枚</span>
                      <span className="nori-admin-pill">已核销 {whitelistedSummary.redeemedCodes ?? whitelistedSummary.totalRedemptions} 人</span>
                    </div>
                    <input
                      type="text"
                      value={whitelistedSearch}
                      onChange={(e) => setWhitelistedSearch(e.target.value)}
                      placeholder="筛选邀请码 / 开白客户 / 核销人 / 备注…"
                      className="fos-input h-8 w-full max-w-[260px] text-[12px]"
                    />
                  </div>
                  {renderCodeTable(
                    filteredWhitelistedCodes,
                    'whitelisted',
                    whitelistedSearch.trim()
                      ? '没有匹配的开白客户邀请码。'
                      : '暂无开白客户生成的唯一邀请码，在白名单开白后由对应客户生成。',
                  )}
                </div>
              </div>
            )
          })()}
        </div>
      </section>

      {/* 3) Admin Credit Redemption Codes Management */}
      <AdminRedemptionCodesPanel />

      <StudentAccessExpiryModal
        open={Boolean(expiryModalTarget)}
        target={expiryModalTarget}
        endpoint="/api/admin/access-codes"
        extraBody={expiryModalTarget ? { studentUserId: expiryModalTarget.userId } : {}}
        onClose={() => setExpiryModalTarget(null)}
        onUpdated={async () => {
          await Promise.all([loadIssuers(issuerSearch), loadCodes(), loadConsumptionLedger()])
        }}
      />
    </div>
  )
}
