'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { AdminAlert, AdminLoading, AdminSearch } from '@/components/admin/PlatformAdminShell'
import { AppIcon } from '@/components/ui/icons'
import { apiFetch } from '@/lib/api-fetch'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import { notify } from '@/lib/ui/feedback'
import { AccountConcurrencyModal, type AccountConcurrencyTarget } from '@/components/admin/AccountConcurrencyModal'

interface PersonalUserRow {
  id: string
  name: string
  status: string
  phoneMasked: string | null
  inviteCode: string | null
  membershipTier: string
  createdAt: string
  lastLoginAt: string | null
  balancePoints: number
  frozenPoints: number
  totalSpentPoints: number
  expiringPoints: number
  permanentPoints: number
  workspaceMode: string
  concurrency?: { analysis: number; image: number; video: number; voice: number; cap: number }
}

interface PersonalDetailPayload {
  user: PersonalUserRow & {
    ahaOfferExpiresAt: string | null
    ahaOfferUsedAt: string | null
  }
  buckets: Array<{
    id: string
    sourceType: string
    initialPoints: unknown
    remainingPoints: unknown
    frozenPoints: unknown
    expiresAt: string | null
    status: string
  }>
  orders: Array<{
    orderNo: string
    planCode: string
    provider: string
    status: string
    payableFen: number
    createdAt: string
  }>
}

const SOURCE_TYPE_LABELS: Record<string, string> = {
  signup_trial: '新客注册体验分',
  referral_bonus: '好友邀请奖励',
  subscription_cycle: '会员周期积分',
  credit_pack: '永久加油包',
  admin_grant: '管理员手工调账',
}

const BUCKET_STATUS_LABELS: Record<string, string> = {
  active: '生效中',
  depleted: '已耗尽',
  expired: '已过期',
  expiring_frozen: '过期在途保护',
}

const ORDER_STATUS_LABELS: Record<string, string> = {
  pending: '待支付',
  paid: '已支付处理中',
  settled: '已生效',
  refunded: '已退款',
  closed: '已关闭',
  failed: '失败',
}

const PROVIDER_LABELS: Record<string, string> = {
  alipay: '支付宝',
  wechat: '微信支付',
  mock: '沙箱 Mock',
}

export function AdminPersonalAccountsPanel() {
  const [users, setUsers] = useState<PersonalUserRow[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [query, setQuery] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [tier, setTier] = useState('all')
  const [status, setStatus] = useState('all')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [confirmDisableId, setConfirmDisableId] = useState('')
  const listReqSeqRef = useRef(0)

  const [detailUserId, setDetailUserId] = useState<string | null>(null)
  const [detail, setDetail] = useState<PersonalDetailPayload | null>(null)
  const [loadingDetail, setLoadingDetail] = useState(false)
  const [grantPoints, setGrantPoints] = useState('500')
  const [grantNote, setGrantNote] = useState('')
  const [mutating, setMutating] = useState(false)
  const [concurrencyTarget, setConcurrencyTarget] = useState<AccountConcurrencyTarget | null>(null)

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(query.trim())
    }, 250)
    return () => window.clearTimeout(timer)
  }, [query])

  useEffect(() => {
    if (!detailUserId) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !mutating) {
        setDetailUserId(null)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [detailUserId, mutating])

  const loadList = useCallback(async () => {
    const reqId = ++listReqSeqRef.current
    setLoading(true)
    try {
      const params = new URLSearchParams({
        page: String(page),
        pageSize: '20',
        ...(tier !== 'all' ? { tier } : {}),
        ...(status !== 'all' ? { status } : {}),
        ...(debouncedQuery ? { q: debouncedQuery } : {}),
      })
      const response = await apiFetch(`/api/admin/accounts/personal?${params.toString()}`, { cache: 'no-store' })
      if (!response.ok) throw new Error(await readApiErrorMessage(response, '加载个人用户列表失败'))
      if (reqId !== listReqSeqRef.current) return
      const payload = (await response.json()) as { users: PersonalUserRow[]; total: number }
      setUsers(payload.users)
      setTotal(payload.total)
      setError('')
    } catch (err) {
      if (reqId !== listReqSeqRef.current) return
      setError(err instanceof Error ? err.message : '加载个人用户列表失败')
    } finally {
      if (reqId === listReqSeqRef.current) {
        setLoading(false)
      }
    }
  }, [page, debouncedQuery, status, tier])

  useEffect(() => {
    void loadList()
  }, [loadList])

  const openDetail = async (userId: string) => {
    setDetailUserId(userId)
    setLoadingDetail(true)
    setDetail(null)
    try {
      const response = await apiFetch(`/api/admin/accounts/personal/${encodeURIComponent(userId)}`, { cache: 'no-store' })
      if (!response.ok) throw new Error(await readApiErrorMessage(response, '加载个人用户详情失败'))
      const payload = (await response.json()) as PersonalDetailPayload
      setDetail(payload)
    } catch (err) {
      notify(err instanceof Error ? err.message : '加载详情失败', 'error')
      setDetailUserId(null)
    } finally {
      setLoadingDetail(false)
    }
  }

  const toggleUserStatus = async (targetUser: PersonalUserRow) => {
    const nextStatus = targetUser.status === 'active' ? 'disabled' : 'active'
    setMutating(true)
    try {
      const response = await apiFetch(`/api/admin/accounts/personal/${encodeURIComponent(targetUser.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: nextStatus }),
      })
      if (!response.ok) throw new Error(await readApiErrorMessage(response, '状态更新失败'))
      notify(nextStatus === 'active' ? '已启用账号' : '已停用账号', 'success')
      await loadList()
      if (detailUserId === targetUser.id) {
        await openDetail(targetUser.id)
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : '状态更新失败', 'error')
    } finally {
      setMutating(false)
      setConfirmDisableId('')
    }
  }

  const grantManualPoints = async () => {
    if (!detailUserId) return
    const pts = Number.parseInt(grantPoints, 10)
    if (!Number.isSafeInteger(pts) || pts <= 0) {
      notify('请输入有效正整数积分', 'error')
      return
    }
    setMutating(true)
    try {
      const response = await apiFetch(`/api/admin/accounts/personal/${encodeURIComponent(detailUserId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ grantPoints: pts, note: grantNote.trim() || undefined }),
      })
      if (!response.ok) throw new Error(await readApiErrorMessage(response, '调账失败'))
      notify(`已为该个人用户充值 ${pts} 永久积分`, 'success')
      setGrantNote('')
      await loadList()
      await openDetail(detailUserId)
    } catch (err) {
      notify(err instanceof Error ? err.message : '调账失败', 'error')
    } finally {
      setMutating(false)
      setConfirmDisableId('')
    }
  }

  return (
    <section className="nori-admin-panel">
      <div className="nori-admin-panel-head">
        <div>
          <h2>个人版用户（C2C 手机自助注册）</h2>
          <p>采用轻量分页查询，支持按手机号掩码、邀请码、昵称或 UID 检索，点击右侧详情按需加载分桶与订单。</p>
        </div>
        <AdminSearch
          value={query}
          onChange={(val) => {
            setPage(1)
            setQuery(val)
          }}
          placeholder="搜索昵称 / 手机掩码 / 邀请码 / UID"
        />
      </div>

      <div className="nori-admin-toolbar-bar">
        <div className="nori-admin-filter-row">
          <select
            className="fos-input nori-admin-input-dense w-auto"
            value={tier}
            onChange={(e) => { setPage(1); setTier(e.target.value) }}
            aria-label="会员等级筛选"
          >
            <option value="all">全部会员等级</option>
            <option value="free">Free 体验</option>
            <option value="creator">Creator</option>
            <option value="pro">Pro</option>
            <option value="studio">Studio</option>
          </select>
          <select
            className="fos-input nori-admin-input-dense w-auto"
            value={status}
            onChange={(e) => { setPage(1); setStatus(e.target.value) }}
            aria-label="账号状态筛选"
          >
            <option value="all">全部状态</option>
            <option value="active">启用中</option>
            <option value="disabled">已停用</option>
          </select>
          <button type="button" onClick={() => void loadList()} className="fos-btn fos-btn-ghost fos-btn-sm">
            <AppIcon name="refresh" className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />刷新
          </button>
        </div>
        <span className="text-[12px] nori-admin-muted">共 {total} 位个人版用户</span>
      </div>

      {error ? <div className="p-4"><AdminAlert tone="error">{error}</AdminAlert></div> : null}

      <div className="overflow-x-auto">
        {loading ? (
          <div className="p-6"><AdminLoading label="加载个人用户列表..." /></div>
        ) : (
          <table className="w-full text-left text-[12px]">
            <thead className="border-b border-white/10 text-white/60">
              <tr>
                <th className="px-4 py-3">用户昵称 / 手机</th>
                <th className="px-4 py-3">邀请码</th>
                <th className="px-4 py-3">会员等级</th>
                <th className="px-4 py-3">可用分（周期 / 永久）</th>
                <th className="px-4 py-3">状态</th>
                <th className="px-4 py-3">注册时间</th>
                <th className="px-4 py-3">操作</th>
              </tr>
            </thead>
            <tbody>
              {users.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-white/45">暂无个人版用户</td>
                </tr>
              ) : users.map((u) => (
                <tr key={u.id} className="border-b border-white/5 hover:bg-white/[0.02]">
                  <td className="px-4 py-3">
                    <div className="font-semibold">{u.name}</div>
                    <div className="text-[11px] text-white/50">{u.phoneMasked || '-'}</div>
                  </td>
                  <td className="px-4 py-3 font-mono text-[11px]">{u.inviteCode || '-'}</td>
                  <td className="px-4 py-3 uppercase">{u.membershipTier}<div className="text-[10px] text-white/50">并发 {u.concurrency?.analysis ?? 5}/{u.concurrency?.cap ?? 10}</div></td>
                  <td className="px-4 py-3 tabular-nums">
                    <div className="font-bold">{u.balancePoints.toLocaleString('zh-CN')}</div>
                    <div className="text-[10px] text-white/50">
                      周期 {u.expiringPoints} / 永久 {u.permanentPoints}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <span className={`nori-admin-pill ${u.status === 'active' ? 'is-ok' : 'is-bad'}`}>
                      <i />{u.status === 'active' ? '启用' : '停用'}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-white/50">{new Date(u.createdAt).toLocaleDateString('zh-CN')}</td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <button type="button" onClick={() => void openDetail(u.id)} className="fos-btn fos-btn-ghost fos-btn-sm">
                        详情/调账
                      </button>
                      <button type="button" onClick={() => setConcurrencyTarget({ id: u.id, username: u.name, role: 'personal', accountType: 'personal', concurrency: u.concurrency ?? { analysis: 5, image: 5, video: 5, voice: 5, cap: 10 } })} className="fos-btn fos-btn-ghost fos-btn-sm">并发 {u.concurrency?.cap ?? 10}</button>
                      {u.status === 'active' ? (
                        confirmDisableId === u.id ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={mutating}
                              onClick={() => void toggleUserStatus(u)}
                              className="fos-btn fos-btn-sm border border-red-400/40 bg-red-500/20 text-red-200"
                            >
                              确认停用
                            </button>
                            <button
                              type="button"
                              disabled={mutating}
                              onClick={() => setConfirmDisableId('')}
                              className="fos-btn fos-btn-ghost fos-btn-sm"
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={mutating}
                            onClick={() => setConfirmDisableId(u.id)}
                            className="fos-btn fos-btn-ghost fos-btn-sm text-amber-300"
                          >
                            停用
                          </button>
                        )
                      ) : (
                        <button
                          type="button"
                          disabled={mutating}
                          onClick={() => void toggleUserStatus(u)}
                          className="fos-btn fos-btn-ghost fos-btn-sm text-emerald-300"
                        >
                          启用
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="flex items-center justify-between border-t border-white/10 px-4 py-3 text-[12px] text-white/60">
        <span>第 {page} 页</span>
        <div className="flex gap-2">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="fos-btn fos-btn-ghost fos-btn-sm"
          >
            上一页
          </button>
          <button
            type="button"
            disabled={page * 20 >= total}
            onClick={() => setPage((p) => p + 1)}
            className="fos-btn fos-btn-ghost fos-btn-sm"
          >
            下一页
          </button>
        </div>
      </div>

      {detailUserId ? (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/55"
          role="dialog"
          aria-modal="true"
          onClick={(event) => {
            if (event.target === event.currentTarget && !mutating) setDetailUserId(null)
          }}
        >
          <div className="h-full w-full max-w-[520px] overflow-y-auto border-l border-white/15 bg-[#12141a] p-6 shadow-2xl">
            <div className="mb-4 flex items-center justify-between border-b border-white/10 pb-3">
              <h3 className="text-[16px] font-bold">个人用户详情与手工调账</h3>
              <button type="button" onClick={() => setDetailUserId(null)} className="fos-btn fos-btn-ghost fos-btn-sm">
                <AppIcon name="close" className="h-4 w-4" />
              </button>
            </div>

            {loadingDetail || !detail ? (
              <AdminLoading label="加载详情..." />
            ) : (
              <div className="space-y-5 text-[12px]">
                <div className="rounded-[10px] border border-white/10 bg-white/[0.03] p-4 space-y-1.5">
                  <div>昵称：<strong>{detail.user.name}</strong></div>
                  <div>UID：<code className="font-mono text-[11px]">{detail.user.id}</code></div>
                  <div>手机：{detail.user.phoneMasked || '-'} · 等级：{detail.user.membershipTier.toUpperCase()}</div>
                  <div>当前可用：{detail.user.balancePoints.toLocaleString('zh-CN')} 积分（冻结 {detail.user.frozenPoints}）</div>
                </div>

                <div className="rounded-[10px] border border-white/10 bg-white/[0.03] p-4 space-y-2.5">
                  <div className="font-bold">手工加分调账（永久 admin_grant 桶）</div>
                  <div className="flex gap-2">
                    <input
                      type="number"
                      className="fos-input w-32"
                      value={grantPoints}
                      onChange={(e) => setGrantPoints(e.target.value)}
                      placeholder="积分"
                    />
                    <input
                      className="fos-input flex-1"
                      value={grantNote}
                      onChange={(e) => setGrantNote(e.target.value)}
                      placeholder="调账说明（选填）"
                    />
                    <button
                      type="button"
                      disabled={mutating}
                      onClick={() => void grantManualPoints()}
                      className="fos-btn fos-btn-primary fos-btn-sm"
                    >
                      入账
                    </button>
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="font-bold">积分桶明细（{detail.buckets.length}）</div>
                  {detail.buckets.length === 0 ? (
                    <div className="rounded border border-white/10 px-3 py-4 text-center text-white/45">暂无积分发放桶记录</div>
                  ) : (
                    detail.buckets.map((b) => (
                      <div key={b.id} className="flex items-center justify-between rounded border border-white/10 px-3 py-2">
                        <div>
                          <span className="font-medium text-white/90">{SOURCE_TYPE_LABELS[b.sourceType] || b.sourceType}</span>
                          <span className="ml-2 text-white/50">{BUCKET_STATUS_LABELS[b.status] || b.status}</span>
                        </div>
                        <div className="text-right tabular-nums">
                          <div>余 {Number(b.remainingPoints)} / 初始 {Number(b.initialPoints)}</div>
                          <div className="text-[10px] text-white/45">
                            {b.expiresAt ? `到期 ${new Date(b.expiresAt).toLocaleDateString('zh-CN')}` : '永久不过期'}
                          </div>
                        </div>
                      </div>
                    ))
                  )}
                </div>

                <div className="space-y-2">
                  <div className="font-bold">支付订单（{detail.orders.length}）</div>
                  {detail.orders.length === 0 ? (
                    <div className="rounded border border-white/10 px-3 py-4 text-center text-white/45">暂无支付订单记录</div>
                  ) : (
                    detail.orders.map((ord) => (
                      <div key={ord.orderNo} className="flex items-center justify-between rounded border border-white/10 px-3 py-2">
                        <div>
                          <div className="font-mono text-[11px]">{ord.orderNo}</div>
                          <div className="text-white/50">{ord.planCode} · {PROVIDER_LABELS[ord.provider] || ord.provider}</div>
                        </div>
                        <div className="text-right">
                          <div className="font-bold">¥{(ord.payableFen / 100).toFixed(2)}</div>
                          <div className="text-[10px] text-white/50">{ORDER_STATUS_LABELS[ord.status] || ord.status}</div>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      ) : null}
      <AccountConcurrencyModal open={Boolean(concurrencyTarget)} target={concurrencyTarget} onClose={() => setConcurrencyTarget(null)} onSaved={(updated) => { const uid = concurrencyTarget?.id; if (!uid) return; setUsers((cur) => cur.map((x) => (x.id === uid ? { ...x, concurrency: updated } : x))); setConcurrencyTarget((cur) => (cur ? { ...cur, concurrency: updated } : null)); notify('已更新并发配置', 'success') }} />
    </section>
  )
}
