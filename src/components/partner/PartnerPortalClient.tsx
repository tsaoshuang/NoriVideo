'use client'

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from '@/i18n/navigation'
import { FosShell } from '@/components/frameos/FosShell'
import { AppIcon, type AppIconName } from '@/components/ui/icons'
import { apiFetch } from '@/lib/api-fetch'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import { useScreencastCleanMode } from '@/lib/ui/screencast-mode'
import { notify } from '@/lib/ui/feedback'
import { PartnerCodesTab, type CodeQuotas, type CodeRowItem } from './PartnerCodesTab'
import { PartnerSettlementTab } from './PartnerSettlementTab'
import {
  PartnerStudentsRevenueTab,
  type CrmCustomerItem,
  type LedgerItem,
  type SubDealerItem,
} from './PartnerAuditTabs'

type PartnerTab = 'codes' | 'students' | 'settlement'

interface ProfilePayload {
  enrolled: boolean
  enrollmentMode?: 'invite_or_apply' | 'open_self_serve'
  latestApplication?: null | {
    id: string
    status: string
    reviewNote: string | null
    createdAt: string
  }
  userInviteCode: string | null
  isReadOnly: boolean
  profile: null | {
    userId: string
    level: string
    status: string
    entityType: string
    companyName: string | null
    contractNo: string | null
    contractSignedAt: string | null
    parentDealerUserId: string | null
    realNameStatus: string
    realNameMasked: string | null
    freezeReason: string | null
    enterpriseRecruitEligible: boolean
    payoutSummary: null | { channel: string; accountMasked: string; holderMasked: string }
  }
  quotas: CodeQuotas | null
  levelPolicy: {
    level: string
    label: string
    subFirstBps: number
    subRenewBps: number
    packBps: number
    l2SubBps: number
    l2PackBps: number
  }
}

interface OverviewPayload {
  enrolled: boolean
  wallet: null | {
    frozenCny: number
    availableCny: number
    withdrawingCny: number
    invoiceHoldCny: number
    withdrawableCny: number
    totalEarnedCny: number
    totalWithdrawnCny: number
    totalConvertedToCreditsCny: number
    totalClawbackCny: number
  }
}

const TABS: Array<{ key: PartnerTab; label: string; icon: AppIconName }> = [
  { key: 'codes', label: '班期与发码', icon: 'link' },
  { key: 'students', label: '学员与收益', icon: 'usersRound' },
  { key: 'settlement', label: '提现与设置', icon: 'coins' },
]

export function PartnerPortalClient() {
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const [tab, setTab] = useState<PartnerTab>('codes')
  const [screencastCleanMode, setScreencastCleanMode] = useScreencastCleanMode()

  const [joinCodeInput, setJoinCodeInput] = useState('')
  const [joinPreviewName, setJoinPreviewName] = useState('')
  const [joiningChannel, setJoiningChannel] = useState(false)
  const [enrolling, setEnrolling] = useState(false)

  const [loading, setLoading] = useState(true)
  const [profileData, setProfileData] = useState<ProfilePayload | null>(null)
  const [overview, setOverview] = useState<OverviewPayload | null>(null)
  const [codes, setCodes] = useState<CodeRowItem[]>([])
  const [quotas, setQuotas] = useState<CodeQuotas | null>(null)
  const [settlementRefreshKey, setSettlementRefreshKey] = useState(0)

  const [selectedCodeId, setSelectedCodeId] = useState('all')
  const [crmItems, setCrmItems] = useState<CrmCustomerItem[]>([])
  const [crmSubDealers, setCrmSubDealers] = useState<SubDealerItem[]>([])
  const [crmCursor, setCrmCursor] = useState<string | null>(null)
  const [loadingCrm, setLoadingCrm] = useState(false)

  const [ledgerItems, setLedgerItems] = useState<LedgerItem[]>([])
  const [ledgerCursor, setLedgerCursor] = useState<string | null>(null)
  const [ledgerStatus, setLedgerStatus] = useState('all')
  const [loadingLedger, setLoadingLedger] = useState(false)

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    let incomingJoin = (params.get('join') || params.get('recruit') || '').trim().toUpperCase()
    if (!incomingJoin) {
      try {
        incomingJoin = (window.sessionStorage.getItem('lm_pending_channel_join') || '').trim().toUpperCase()
      } catch {
        // ignore
      }
    }
    if (incomingJoin) {
      setJoinCodeInput(incomingJoin)
      void fetch(`/api/referral/preview?code=${encodeURIComponent(incomingJoin)}`, { credentials: 'include' })
        .then((res) => (res.ok ? res.json() : null))
        .then((data: { valid?: boolean; namespace?: string; referrerLabel?: string } | null) => {
          if (data?.valid && data.namespace === 'CHANNEL_INVITE' && data.referrerLabel) {
            setJoinPreviewName(data.referrerLabel)
          }
        })
        .catch(() => {})
    }
    const tabParam = params.get('tab') as PartnerTab | null
    if (tabParam && TABS.some((t) => t.key === tabParam)) {
      setTab(tabParam)
    }
  }, [])

  const loadCore = useCallback(async () => {
    setLoading(true)
    try {
      const [profRes, ovRes, codesRes] = await Promise.all([
        apiFetch('/api/partner/profile', { cache: 'no-store', headers: { 'x-silent-paywall': '1' } }),
        apiFetch('/api/partner/overview', { cache: 'no-store', headers: { 'x-silent-paywall': '1' } }),
        apiFetch('/api/partner/codes', { cache: 'no-store', headers: { 'x-silent-paywall': '1' } }),
      ])
      if (profRes.ok) setProfileData((await profRes.json()) as ProfilePayload)
      if (ovRes.ok) setOverview((await ovRes.json()) as OverviewPayload)
      if (codesRes.ok) {
        const cJson = (await codesRes.json()) as { codes?: CodeRowItem[]; quotas?: CodeQuotas | null }
        setCodes(cJson.codes || [])
        setQuotas(cJson.quotas || null)
      }
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void loadCore() }, [loadCore])
  useEffect(() => { scrollContainerRef.current?.scrollTo({ top: 0 }) }, [tab])

  const loadCrm = useCallback(async (opts: { reset?: boolean; cursor?: string | null; codeId: string }) => {
    setLoadingCrm(true)
    try {
      const params = new URLSearchParams({
        limit: '20',
        ...(opts.codeId !== 'all' ? { codeId: opts.codeId } : {}),
        ...(opts.cursor ? { cursor: opts.cursor } : {}),
      })
      const res = await apiFetch(`/api/partner/crm?${params.toString()}`, {
        cache: 'no-store',
        headers: { 'x-silent-paywall': '1' },
      })
      if (res.ok) {
        const json = (await res.json()) as {
          items: CrmCustomerItem[]
          subDealers?: SubDealerItem[]
          nextCursor: string | null
        }
        setCrmItems((prev) => (opts.reset ? json.items : [...prev, ...json.items]))
        setCrmSubDealers(json.subDealers || [])
        setCrmCursor(json.nextCursor)
      }
    } finally {
      setLoadingCrm(false)
    }
  }, [])

  const loadLedger = useCallback(async (opts: { reset?: boolean; cursor?: string | null; status: string; codeId: string }) => {
    setLoadingLedger(true)
    try {
      const params = new URLSearchParams({
        limit: '20',
        status: opts.status,
        ...(opts.codeId !== 'all' ? { codeId: opts.codeId } : {}),
        ...(opts.cursor ? { cursor: opts.cursor } : {}),
      })
      const res = await apiFetch(`/api/partner/ledger?${params.toString()}`, {
        cache: 'no-store',
        headers: { 'x-silent-paywall': '1' },
      })
      if (res.ok) {
        const json = (await res.json()) as { items: LedgerItem[]; nextCursor: string | null }
        setLedgerItems((prev) => (opts.reset ? json.items : [...prev, ...json.items]))
        setLedgerCursor(json.nextCursor)
      }
    } finally {
      setLoadingLedger(false)
    }
  }, [])

  useEffect(() => {
    if (!profileData?.enrolled || tab !== 'students') return
    void loadCrm({ reset: true, codeId: selectedCodeId })
    void loadLedger({ reset: true, status: ledgerStatus, codeId: selectedCodeId })
  }, [tab, profileData?.enrolled, selectedCodeId, ledgerStatus, loadCrm, loadLedger])

  const handleRefreshAll = async () => {
    await loadCore()
    if (!profileData?.enrolled) return
    if (tab === 'students') {
      await Promise.all([
        loadCrm({ reset: true, codeId: selectedCodeId }),
        loadLedger({ reset: true, status: ledgerStatus, codeId: selectedCodeId }),
      ])
    }
    if (tab === 'settlement') setSettlementRefreshKey((k) => k + 1)
  }

  const handleJoinViaChannelCode = async (event?: FormEvent) => {
    event?.preventDefault()
    const cleanCode = joinCodeInput.trim().toUpperCase()
    if (!cleanCode || joiningChannel) return
    setJoiningChannel(true)
    try {
      const res = await apiFetch('/api/partner/recruit-bind', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-silent-paywall': '1' },
        body: JSON.stringify({ recruitCode: cleanCode }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '渠道邀请码绑定失败'))
      try { window.sessionStorage.removeItem('lm_pending_channel_join') } catch { /* ignore */ }
      notify('已开通蓝喵推广中心并完成渠道绑定！', 'success')
      setJoinCodeInput('')
      setJoinPreviewName('')
      await loadCore()
    } catch (err) {
      notify(err instanceof Error ? err.message : '绑定失败', 'error')
    } finally {
      setJoiningChannel(false)
    }
  }

  const handleOpenSelfServeEnroll = async () => {
    setEnrolling(true)
    try {
      const res = await apiFetch('/api/partner/profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-silent-paywall': '1' },
        body: JSON.stringify({ action: 'enroll' }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '开通失败'))
      notify('已开通蓝喵推广中心，默认分享码已原位升级！', 'success')
      await loadCore()
    } catch (err) {
      notify(err instanceof Error ? err.message : '开通失败', 'error')
    } finally {
      setEnrolling(false)
    }
  }

  const toggleScreencastMode = () => {
    const next = !screencastCleanMode
    setScreencastCleanMode(next)
    notify(
      next
        ? '已开启教学录屏纯净模式：侧栏推广入口已隐藏，可随时从顶栏小灰点或个人中心恢复。'
        : '已退出教学录屏纯净模式。',
      'success',
    )
  }

  const enrolled = Boolean(profileData?.enrolled)
  const isReadOnly = Boolean(profileData?.isReadOnly)
  const enrollmentMode = profileData?.enrollmentMode || 'invite_or_apply'

  return (
    <FosShell activeKey="partner" titlebarTitle="蓝喵推广中心">
      <div ref={scrollContainerRef} className="fos-scroll">
        <div className="mx-auto w-full max-w-[1120px] space-y-6 px-6 py-6 pb-12">
          <header className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-[24px] font-bold tracking-tight text-[var(--fos-text-1)]">蓝喵推广中心</h1>
                {enrolled && profileData?.profile ? (
                  <span className="rounded-full border border-indigo-400/30 bg-indigo-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-200">
                    {profileData.levelPolicy.label}
                  </span>
                ) : null}
              </div>
              <p className="mt-1 text-[13px] text-[var(--fos-text-3)]">
                为课程班期与内容渠道生成专属分享码，实时查看学员转化与收益结算。
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {enrolled ? (
                <button
                  type="button"
                  onClick={toggleScreencastMode}
                  data-testid="partner-screencast-toggle"
                  className={`fos-btn fos-btn-sm ${screencastCleanMode ? 'fos-btn-primary' : 'fos-btn-ghost'}`}
                >
                  <AppIcon name="monitor" className="mr-1.5 h-3.5 w-3.5" />
                  {screencastCleanMode ? '退出教学录屏模式' : '开启教学录屏纯净模式'}
                </button>
              ) : null}
              <button
                type="button"
                disabled={loading}
                onClick={() => void handleRefreshAll()}
                className="fos-btn fos-btn-ghost fos-btn-sm"
              >
                <AppIcon name="refresh" className={`mr-1.5 h-3.5 w-3.5${loading ? ' animate-spin' : ''}`} />
                刷新
              </button>
            </div>
          </header>

          {loading ? (
            <div className="rounded-[16px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)] p-10 text-center text-[13px] text-[var(--fos-text-3)]">
              正在加载推广中心数据…
            </div>
          ) : !enrolled ? (
            <div className="grid gap-6 md:grid-cols-2">
              {/* Path 1: T1 Channel Invite Code (P-) */}
              <form
                onSubmit={(e) => void handleJoinViaChannelCode(e)}
                className="rounded-[16px] border border-indigo-400/25 bg-[var(--fos-bg-2)] p-6 space-y-4"
              >
                <div className="inline-flex items-center gap-1.5 rounded-full bg-indigo-500/15 px-3 py-1 text-[11px] font-semibold text-indigo-300">
                  受邀加入合作渠道
                </div>
                <h2 className="text-[18px] font-bold text-[var(--fos-text-1)]">使用渠道邀请码开通</h2>
                {joinPreviewName ? (
                  <div className="rounded-xl border border-emerald-400/25 bg-emerald-500/10 px-3.5 py-2.5 text-[12px] text-emerald-200">
                    已识别来自「<strong>{joinPreviewName}</strong>」的渠道邀请码，点击下方按钮立即开通并绑定归属。
                  </div>
                ) : (
                  <p className="text-[13px] text-[var(--fos-text-3)]">
                    如果您有合作机构提供的 <code className="font-mono text-white">P</code> 开头渠道邀请码，输入后立即开通推广中心，原有默认分享码自动原位升级。
                  </p>
                )}
                <input
                  type="text"
                  value={joinCodeInput}
                  onChange={(e) => setJoinCodeInput(e.target.value.toUpperCase())}
                  placeholder="请输入 P 开头渠道邀请码"
                  maxLength={16}
                  className="fos-input w-full font-mono"
                />
                <button
                  type="submit"
                  disabled={joiningChannel || !joinCodeInput.trim()}
                  className="fos-btn fos-btn-primary w-full justify-center"
                >
                  {joiningChannel ? '正在开通并绑定…' : '确认加入并开通推广中心'}
                </button>
              </form>

              {/* Path 2: Independent Instructor Application (or open self-serve if configured) */}
              <div className="rounded-[16px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)] p-6 space-y-4 flex flex-col justify-between">
                <div className="space-y-3">
                  <div className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1 text-[11px] font-semibold text-white/75">
                    独立讲师 / 机构合作
                  </div>
                  <h2 className="text-[18px] font-bold text-[var(--fos-text-1)]">
                    {enrollmentMode === 'open_self_serve' ? '一键免费开通推广中心' : '提交渠道合作申请'}
                  </h2>
                  <p className="text-[13px] leading-relaxed text-[var(--fos-text-3)]">
                    {profileData?.latestApplication?.status === 'pending'
                      ? '您的独立合作申请正在审核中，审核通过后将自动为您开通推广中心。'
                      : '面向 AI 短剧讲师、训练营与自媒体创作者，提交渠道简介后由运营专员 1-2 个工作日内审核开通。'}
                  </p>
                </div>

                {enrollmentMode === 'open_self_serve' ? (
                  <button
                    type="button"
                    disabled={enrolling}
                    onClick={() => void handleOpenSelfServeEnroll()}
                    className="fos-btn fos-btn-primary w-full justify-center"
                  >
                    {enrolling ? '正在开通…' : '立即免费开通推广中心'}
                  </button>
                ) : (
                  <Link href={{ pathname: '/partner/apply' }} className="fos-btn fos-btn-ghost w-full justify-center">
                    {profileData?.latestApplication?.status === 'pending' ? '查看我的申请进度' : '填写合作申请表 →'}
                  </Link>
                )}
              </div>
            </div>
          ) : (
            <>
              {isReadOnly ? (
                <div className="rounded-[12px] border border-red-400/35 bg-red-500/10 px-4 py-3 text-[13px] text-red-200 flex items-center gap-2">
                  <AppIcon name="alert" className="h-4 w-4 shrink-0" />
                  <span>
                    当前推广账号处于 <strong>{profileData?.profile?.status === 'banned' ? '已停用' : '已冻结'}</strong> 状态
                    {profileData?.profile?.freezeReason ? `（${profileData.profile.freezeReason}）` : ''}，历史学员与收益记录仍可正常查阅。
                  </span>
                </div>
              ) : null}

              {/* Clean 3-Tab Navigation */}
              <div className="flex flex-wrap gap-2 border-b border-[var(--fos-border-soft)] pb-3" role="tablist">
                {TABS.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    role="tab"
                    aria-selected={tab === item.key}
                    onClick={() => setTab(item.key)}
                    className={`fos-btn fos-btn-sm ${tab === item.key ? 'fos-btn-primary' : 'fos-btn-ghost'}`}
                  >
                    <AppIcon name={item.icon} className="mr-1.5 h-3.5 w-3.5" />
                    {item.label}
                  </button>
                ))}
              </div>

              {tab === 'codes' ? (
                <PartnerCodesTab
                  codes={codes}
                  quotas={quotas}
                  isReadOnly={isReadOnly}
                  enterpriseRecruitEligible={Boolean(profileData?.profile?.enterpriseRecruitEligible)}
                  onInspectCohort={(codeId) => {
                    setSelectedCodeId(codeId)
                    setTab('students')
                  }}
                  onRefresh={loadCore}
                />
              ) : null}

              {tab === 'students' ? (
                <PartnerStudentsRevenueTab
                  wallet={overview?.wallet || null}
                  codes={codes}
                  selectedCodeId={selectedCodeId}
                  onSelectCodeId={(nextCodeId) => {
                    setCrmItems([])
                    setCrmCursor(null)
                    setLedgerItems([])
                    setLedgerCursor(null)
                    setSelectedCodeId(nextCodeId)
                  }}
                  crmItems={crmItems}
                  crmHasMore={Boolean(crmCursor)}
                  loadingCrm={loadingCrm}
                  onLoadMoreCrm={() => void loadCrm({ reset: false, cursor: crmCursor, codeId: selectedCodeId })}
                  ledgerItems={ledgerItems}
                  ledgerStatus={ledgerStatus}
                  ledgerHasMore={Boolean(ledgerCursor)}
                  loadingLedger={loadingLedger}
                  onChangeLedgerStatus={(nextStatus) => {
                    setLedgerItems([])
                    setLedgerCursor(null)
                    setLedgerStatus(nextStatus)
                  }}
                  onLoadMoreLedger={() => void loadLedger({ reset: false, cursor: ledgerCursor, status: ledgerStatus, codeId: selectedCodeId })}
                  subDealers={crmSubDealers}
                  enterpriseRecruitEligible={Boolean(profileData?.profile?.enterpriseRecruitEligible)}
                />
              ) : null}

              {tab === 'settlement' && profileData?.profile && overview?.wallet ? (
                <PartnerSettlementTab
                  profile={profileData.profile}
                  wallet={overview.wallet}
                  isReadOnly={isReadOnly}
                  refreshKey={settlementRefreshKey}
                  onRefreshCore={loadCore}
                />
              ) : null}
            </>
          )}
        </div>
      </div>
    </FosShell>
  )
}
