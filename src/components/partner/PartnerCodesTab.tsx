'use client'

import { useRef, useState, type FormEvent } from 'react'
import { useLocale } from 'next-intl'
import { ViewportDialogLayer } from '@/components/frameos/ViewportDialogLayer'
import { AppIcon } from '@/components/ui/icons'
import { SIGNUP_TRIAL_POLICY } from '@/lib/account/hierarchy'
import { apiFetch } from '@/lib/api-fetch'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import { encodeQrMatrix } from '@/lib/qr/encode-qr'
import { copyTextToClipboard } from '@/lib/ui/clipboard'
import { notify } from '@/lib/ui/feedback'

export interface CodeRowItem {
  id: string
  code: string
  purpose: string
  isPrimary: boolean
  isVanity: boolean
  label: string | null
  utmSource: string | null
  utmCampaign: string | null
  discountBps: number
  startsAt: string | null
  expiresAt: string | null
  maxRedemptions: number | null
  usedRedemptions: number
  status: string
  disabledAt: string | null
  cooldownUntil: string | null
  createdAt: string
  stats: {
    clicks: number
    uniqueVisitors: number
    signups: number
    firstPaidUsers: number
    paidOrders: number
    gmvFen: number
    commissionCny: number
  }
}

export interface CodeQuotas {
  level: string
  usedActiveAndCooldown: number
  maxActiveAndCooldown: number
  usedVanity: number
  maxVanity: number
  usedMint30d: number
  maxMint30d: number
  usedRecruit: number
  maxRecruit: number
  enterpriseRecruitEligible: boolean
}

function formatDiscountPill(discountBps: number): string {
  if (!discountBps || discountBps <= 0) return '无额外折扣'
  const fold = (10000 - discountBps) / 1000
  return `首单 ${Number.isInteger(fold) ? String(fold) : fold.toFixed(1).replace(/\.0$/, '')} 折`
}

function drawQrMatrixOnPoster(
  ctx: CanvasRenderingContext2D,
  text: string,
  originX: number,
  originY: number,
  size: number,
) {
  const { size: modulesCount, modules } = encodeQrMatrix(text)
  const quiet = 4
  const totalModules = modulesCount + quiet * 2
  const cellSize = Math.max(2, Math.floor(size / totalModules))
  const totalPx = totalModules * cellSize
  const offsetX = Math.round(originX + (size - totalPx) / 2)
  const offsetY = Math.round(originY + (size - totalPx) / 2)

  ctx.fillStyle = '#FFFFFF'
  ctx.fillRect(offsetX, offsetY, totalPx, totalPx)

  ctx.fillStyle = '#0F172A'
  for (let r = 0; r < modulesCount; r += 1) {
    for (let c = 0; c < modulesCount; c += 1) {
      if (!modules[r][c]) continue
      ctx.fillRect(
        offsetX + (c + quiet) * cellSize,
        offsetY + (r + quiet) * cellSize,
        cellSize,
        cellSize,
      )
    }
  }
}

function downloadPromoPosterPng(code: string, discountBps: number, label: string | null) {
  const shareUrl = `${window.location.origin}/?s=${encodeURIComponent(code)}`
  const canvas = document.createElement('canvas')
  canvas.width = 720
  canvas.height = 960
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    notify('当前浏览器不支持生成海报', 'error')
    return
  }

  ctx.fillStyle = '#0B0F1A'
  ctx.fillRect(0, 0, canvas.width, canvas.height)

  ctx.strokeStyle = '#2A3347'
  ctx.lineWidth = 2
  ctx.strokeRect(28, 28, canvas.width - 56, canvas.height - 56)

  ctx.fillStyle = '#818CF8'
  ctx.font = 'bold 24px sans-serif'
  ctx.fillText('蓝喵TV · AI 短剧创作工坊', 64, 96)

  ctx.fillStyle = '#F8FAFC'
  ctx.font = 'bold 40px sans-serif'
  ctx.fillText('让每个创意，直达大银幕', 64, 160)

  ctx.fillStyle = '#94A3B8'
  ctx.font = '22px sans-serif'
  ctx.fillText(label || '专属课程 / 创作分享通道', 64, 210)

  ctx.fillStyle = '#151B2B'
  ctx.fillRect(64, 258, 592, 156)
  ctx.strokeStyle = '#6366F1'
  ctx.lineWidth = 2
  ctx.strokeRect(64, 258, 592, 156)

  ctx.fillStyle = '#CBD5E1'
  ctx.font = '20px sans-serif'
  ctx.fillText('专属分享码', 96, 306)
  ctx.fillStyle = '#E0E7FF'
  ctx.font = 'bold 50px monospace'
  ctx.fillText(code, 96, 374)

  if (discountBps > 0) {
    ctx.fillStyle = '#34D399'
    ctx.font = 'bold 24px sans-serif'
    ctx.fillText(`首次开通会员立享 ${((10000 - discountBps) / 1000).toFixed(1).replace(/\.0$/, '')} 折`, 376, 366)
  }

  drawQrMatrixOnPoster(ctx, shareUrl, 224, 468, 272)

  ctx.fillStyle = '#E2E8F0'
  ctx.font = '20px sans-serif'
  ctx.fillText(`微信扫码或访问链接注册，免费领取 ${SIGNUP_TRIAL_POLICY.baseTrialPoints} 体验积分`, 112, 812)
  ctx.fillStyle = '#64748B'
  ctx.font = '16px monospace'
  ctx.fillText(shareUrl.slice(0, 62), 96, 858)

  const link = document.createElement('a')
  link.download = `lanmiao-share-${code}.png`
  link.href = canvas.toDataURL('image/png')
  link.click()
  notify(`已生成并下载分享海报 (${code})`, 'success')
}

export function PartnerCodesTab({
  codes,
  quotas,
  isReadOnly,
  enterpriseRecruitEligible,
  onInspectCohort,
  onRefresh,
}: {
  codes: CodeRowItem[]
  quotas: CodeQuotas | null
  isReadOnly: boolean
  enterpriseRecruitEligible: boolean
  onInspectCohort: (codeId: string) => void
  onRefresh: () => Promise<void>
}) {
  const locale = useLocale()
  const [modalOpen, setModalOpen] = useState(false)
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [label, setLabel] = useState('')
  const [discountBps, setDiscountBps] = useState(500)
  const [vanityCode, setVanityCode] = useState('')
  const [maxRedemptions, setMaxRedemptions] = useState('')
  const [expiresAt, setExpiresAt] = useState('')
  const [utmSource, setUtmSource] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const submittingRef = useRef(false)

  const [disablingId, setDisablingId] = useState('')
  const [confirmDisableId, setConfirmDisableId] = useState('')

  const [channelSectionOpen, setChannelSectionOpen] = useState(false)
  const [channelLabel, setChannelLabel] = useState('')
  const [mintingChannel, setMintingChannel] = useState(false)
  const mintingChannelRef = useRef(false)

  const primaryCode = codes.find((c) => c.isPrimary && c.purpose === 'CUSTOMER_REF') || null
  const cohortCodes = codes.filter((c) => c.purpose === 'CUSTOMER_REF' && !c.isPrimary)
  const channelInviteCodes = codes.filter((c) => c.purpose === 'RECRUIT_SUB_DEALER')

  const copyShortLink = (code: string) => {
    const url = `${window.location.origin}/?s=${encodeURIComponent(code)}`
    void copyTextToClipboard(url).then((ok) => {
      notify(ok ? `已复制短链接：${url}` : '复制失败，请手动复制', ok ? 'success' : 'error')
    })
  }

  const copyCodeText = (code: string) => {
    void copyTextToClipboard(code).then((ok) => {
      notify(ok ? `已复制分享码：${code}` : '复制失败，请手动复制', ok ? 'success' : 'error')
    })
  }

  const copyChannelInviteLink = (code: string) => {
    const url = `${window.location.origin}/${locale}/partner?join=${encodeURIComponent(code)}`
    void copyTextToClipboard(url).then((ok) => {
      notify(ok ? '已复制二级渠道邀请链接' : '复制失败，请手动复制', ok ? 'success' : 'error')
    })
  }

  const handleCreateCohortCode = async (event: FormEvent) => {
    event.preventDefault()
    if (submittingRef.current || submitting) return
    submittingRef.current = true
    setSubmitting(true)
    try {
      const res = await apiFetch('/api/partner/codes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-silent-paywall': '1' },
        body: JSON.stringify({
          purpose: 'CUSTOMER_REF',
          label: label.trim() || '班期分享码',
          discountBps,
          vanityCode: vanityCode.trim() || undefined,
          maxRedemptions: maxRedemptions.trim() ? Number(maxRedemptions) : undefined,
          expiresAt: expiresAt ? new Date(`${expiresAt}T23:59:59+08:00`).toISOString() : undefined,
          utmSource: utmSource.trim() || undefined,
        }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '创建班期分享码失败'))
      notify('班期分享码已创建并立即生效', 'success')
      setLabel('')
      setVanityCode('')
      setMaxRedemptions('')
      setExpiresAt('')
      setUtmSource('')
      setShowAdvanced(false)
      setModalOpen(false)
      await onRefresh()
    } catch (err) {
      notify(err instanceof Error ? err.message : '创建失败', 'error')
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  const handleMintChannelInvite = async (event: FormEvent) => {
    event.preventDefault()
    if (mintingChannelRef.current || mintingChannel) return
    mintingChannelRef.current = true
    setMintingChannel(true)
    try {
      const res = await apiFetch('/api/partner/codes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-silent-paywall': '1' },
        body: JSON.stringify({
          purpose: 'RECRUIT_SUB_DEALER',
          label: channelLabel.trim() || '二级讲师渠道邀请码',
        }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '生成渠道邀请码失败'))
      notify('已生成新的 P 开头渠道邀请码', 'success')
      setChannelLabel('')
      await onRefresh()
    } catch (err) {
      notify(err instanceof Error ? err.message : '生成失败', 'error')
    } finally {
      mintingChannelRef.current = false
      setMintingChannel(false)
    }
  }

  const handleDisable = async (codeId: string, codeText: string) => {
    setDisablingId(codeId)
    try {
      const res = await apiFetch(`/api/partner/codes/${encodeURIComponent(codeId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'x-silent-paywall': '1' },
        body: JSON.stringify({ action: 'disable' }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '停用失败'))
      notify(`分享码 ${codeText} 已停用`, 'success')
      await onRefresh()
    } catch (err) {
      notify(err instanceof Error ? err.message : '停用失败', 'error')
    } finally {
      setDisablingId('')
      setConfirmDisableId('')
    }
  }

  return (
    <div className="space-y-6">
      {/* Default unified share code hero card */}
      {primaryCode ? (
        <section className="rounded-[16px] border border-indigo-400/25 bg-[linear-gradient(135deg,rgba(99,102,241,0.12),rgba(18,22,34,0.95))] p-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2">
                <span className="text-[12px] font-medium text-indigo-300">我的默认分享码（永久有效）</span>
                <span className="rounded-full border border-emerald-400/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                  {formatDiscountPill(primaryCode.discountBps)}
                </span>
              </div>
              <div className="flex flex-wrap items-baseline gap-3">
                <code className="font-mono text-[28px] font-bold tracking-wider text-white" data-testid="partner-primary-code">
                  {primaryCode.code}
                </code>
                <span className="text-[12px] text-white/55">
                  已带来 {primaryCode.stats.signups} 位注册 · {primaryCode.stats.firstPaidUsers} 位付费 · 累计收益 ¥{primaryCode.stats.commissionCny.toFixed(2)}
                </span>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => copyShortLink(primaryCode.code)} className="fos-btn fos-btn-primary fos-btn-sm">
                <AppIcon name="link" className="mr-1.5 h-3.5 w-3.5" />
                复制短链接
              </button>
              <button type="button" onClick={() => copyCodeText(primaryCode.code)} className="fos-btn fos-btn-ghost fos-btn-sm">
                <AppIcon name="copy" className="mr-1.5 h-3.5 w-3.5" />
                复制分享码
              </button>
              <button
                type="button"
                onClick={() => downloadPromoPosterPng(primaryCode.code, primaryCode.discountBps, primaryCode.label)}
                className="fos-btn fos-btn-ghost fos-btn-sm"
              >
                <AppIcon name="download" className="mr-1.5 h-3.5 w-3.5" />
                下载海报
              </button>
            </div>
          </div>
        </section>
      ) : null}

      {/* Cohort / class share codes list */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-[15px] font-bold text-[var(--fos-text-1)]">班期与渠道分享码</h3>
            <p className="mt-0.5 text-[12px] text-[var(--fos-text-3)]">
              按课程班期或投放平台创建独立分享码，方便分别追踪每一期学员的注册与成单效果
              {quotas ? `（当前已用 ${quotas.usedActiveAndCooldown} / ${quotas.maxActiveAndCooldown}）` : ''}。
            </p>
          </div>
          <button
            type="button"
            disabled={isReadOnly}
            onClick={() => setModalOpen(true)}
            data-testid="partner-new-cohort-open"
            className="fos-btn fos-btn-primary fos-btn-sm"
          >
            <AppIcon name="plus" className="mr-1.5 h-3.5 w-3.5" />
            新建班期分享码
          </button>
        </div>

        <div className="overflow-x-auto rounded-[16px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)]">
          <table className="w-full text-left text-[12px]">
            <thead className="border-b border-[var(--fos-border-soft)] text-[var(--fos-text-3)]">
              <tr>
                <th className="px-4 py-3">班期 / 场景</th>
                <th className="px-4 py-3">分享码</th>
                <th className="px-4 py-3">学员首单优惠</th>
                <th className="px-4 py-3">注册 / 付费</th>
                <th className="px-4 py-3">累计收益</th>
                <th className="px-4 py-3">状态</th>
                <th className="px-4 py-3 text-right">操作</th>
              </tr>
            </thead>
            <tbody>
              {cohortCodes.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-[var(--fos-text-4)]">
                    还没有班期分享码。平时可直接使用上方默认分享码，或点击「新建班期分享码」按班级统计转化。
                  </td>
                </tr>
              ) : cohortCodes.map((row) => (
                <tr key={row.id} className="border-b border-[var(--fos-border-soft)]/50">
                  <td className="px-4 py-3">
                    <div className="font-medium text-[var(--fos-text-1)]">{row.label || '未命名班期'}</div>
                    {row.utmSource ? <div className="text-[11px] text-[var(--fos-text-4)]">{row.utmSource}</div> : null}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-1.5">
                      <code className="font-mono text-[13px] font-bold text-indigo-300">{row.code}</code>
                      {row.isVanity ? <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">靓号</span> : null}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-[var(--fos-text-2)]">{formatDiscountPill(row.discountBps)}</td>
                  <td className="px-4 py-3 tabular-nums text-[var(--fos-text-2)]">
                    {row.stats.signups} / {row.stats.firstPaidUsers}
                  </td>
                  <td className="px-4 py-3 font-semibold tabular-nums text-emerald-300">
                    ¥{row.stats.commissionCny.toFixed(2)}
                  </td>
                  <td className="px-4 py-3">
                    {row.status === 'active' ? (
                      <span className="rounded-full border border-emerald-400/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-300">生效中</span>
                    ) : (
                      <span className="rounded-full border border-white/15 bg-white/5 px-2 py-0.5 text-[10px] text-white/50">已停用</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex justify-end gap-1.5">
                      {row.status === 'active' ? (
                        <>
                          <button type="button" onClick={() => copyShortLink(row.code)} className="fos-btn fos-btn-ghost fos-btn-sm" title="复制短链接">
                            复制链接
                          </button>
                          <button type="button" onClick={() => downloadPromoPosterPng(row.code, row.discountBps, row.label)} className="fos-btn fos-btn-ghost fos-btn-sm" title="下载海报">
                            海报
                          </button>
                        </>
                      ) : null}
                      <button type="button" onClick={() => onInspectCohort(row.id)} className="fos-btn fos-btn-ghost fos-btn-sm text-indigo-300">
                        看学员
                      </button>
                      {row.status === 'active' && !isReadOnly ? (
                        confirmDisableId === row.id ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={disablingId === row.id}
                              onClick={() => void handleDisable(row.id, row.code)}
                              className="fos-btn fos-btn-sm border border-amber-400/40 bg-amber-500/20 text-amber-200"
                            >
                              确认停用
                            </button>
                            <button type="button" onClick={() => setConfirmDisableId('')} className="fos-btn fos-btn-ghost fos-btn-sm">
                              取消
                            </button>
                          </div>
                        ) : (
                          <button type="button" onClick={() => setConfirmDisableId(row.id)} className="fos-btn fos-btn-ghost fos-btn-sm text-white/55 hover:text-amber-300">
                            停用
                          </button>
                        )
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Signed T1 enterprise channel invite section (only visible to signed enterprise partners) */}
      {enterpriseRecruitEligible ? (
        <section className="rounded-[16px] border border-sky-400/20 bg-[var(--fos-bg-2)] overflow-hidden">
          <button
            type="button"
            onClick={() => setChannelSectionOpen((v) => !v)}
            className="flex w-full items-center justify-between px-5 py-4 text-left hover:bg-white/[0.02]"
          >
            <div>
              <div className="text-[14px] font-bold text-white">渠道邀请码（签约一级机构专属 · P 开头）</div>
              <div className="mt-0.5 text-[12px] text-white/55">
                发给您旗下的合作讲师或助教加入您的渠道体系（已签发 {channelInviteCodes.filter((c) => c.status === 'active').length} / {quotas?.maxRecruit ?? 0} 枚）。
              </div>
            </div>
            <AppIcon name={channelSectionOpen ? 'chevronDown' : 'chevronRight'} className="h-4 w-4 text-white/60" />
          </button>

          {channelSectionOpen ? (
            <div className="border-t border-white/10 px-5 py-4 space-y-4">
              <form onSubmit={(e) => void handleMintChannelInvite(e)} className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={channelLabel}
                  onChange={(e) => setChannelLabel(e.target.value)}
                  placeholder="渠道备注，例如：华东区讲师团"
                  maxLength={64}
                  disabled={isReadOnly}
                  className="fos-input flex-1 min-w-[200px] py-1.5 text-[12px]"
                />
                <button type="submit" disabled={isReadOnly || mintingChannel} className="fos-btn fos-btn-primary fos-btn-sm">
                  {mintingChannel ? '生成中…' : '生成 P 开头渠道邀请码'}
                </button>
              </form>

              {channelInviteCodes.length > 0 ? (
                <div className="space-y-2">
                  {channelInviteCodes.map((row) => (
                    <div key={row.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-black/20 px-4 py-2.5 text-[12px]">
                      <div>
                        <code className="font-mono font-bold text-sky-300">{row.code}</code>
                        <span className="ml-2 text-white/75">{row.label}</span>
                        <span className="ml-2 text-[11px] text-white/45">{row.status === 'active' ? '生效中' : '已停用'}</span>
                      </div>
                      {row.status === 'active' ? (
                        <div className="flex gap-1.5">
                          <button type="button" onClick={() => copyChannelInviteLink(row.code)} className="fos-btn fos-btn-ghost fos-btn-sm">
                            复制邀请链接
                          </button>
                          <button type="button" onClick={() => copyCodeText(row.code)} className="fos-btn fos-btn-ghost fos-btn-sm">
                            复制码
                          </button>
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}

      {/* 2-step clean modal for creating a cohort share code */}
      {modalOpen ? (
        <ViewportDialogLayer>
          <div
            className="fixed inset-0 z-[70] flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm"
            role="dialog"
            aria-modal="true"
            aria-label="新建班期分享码"
            onClick={(event) => {
              if (event.target === event.currentTarget && !submitting) setModalOpen(false)
            }}
          >
            <form
              onSubmit={(e) => void handleCreateCohortCode(e)}
              className="w-full max-w-[460px] space-y-5 rounded-[16px] border border-[var(--fos-border-strong)] bg-[var(--fos-bg-3)] p-6 text-[var(--fos-text-1)] shadow-2xl"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-[16px] font-bold">新建班期分享码</h3>
                <button type="button" onClick={() => setModalOpen(false)} className="text-white/50 hover:text-white">
                  <AppIcon name="close" className="h-4 w-4" />
                </button>
              </div>

              <label className="block space-y-1.5 text-[13px]">
                <span className="font-medium text-white/85">1. 班期或投放场景名称</span>
                <input
                  type="text"
                  required
                  maxLength={64}
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="例如：3月短剧特训营 / 抖音直播课"
                  autoFocus
                  className="fos-input w-full"
                />
              </label>

              <div className="space-y-2 text-[13px]">
                <div className="font-medium text-white/85">2. 学员首单优惠</div>
                <div className="grid grid-cols-3 gap-2">
                  {([
                    [500, '95 折', '立减 5% · 推荐'],
                    [200, '98 折', '立减 2%'],
                    [0, '无折扣', '按原价开通'],
                  ] as const).map(([bps, title, sub]) => (
                    <button
                      key={bps}
                      type="button"
                      onClick={() => setDiscountBps(bps)}
                      className={`rounded-xl border px-3 py-2.5 text-left transition ${
                        discountBps === bps
                          ? 'border-indigo-400 bg-indigo-500/15 text-white'
                          : 'border-white/10 bg-white/[0.03] text-white/70 hover:border-white/25'
                      }`}
                    >
                      <div className="font-semibold">{title}</div>
                      <div className="mt-0.5 text-[11px] text-white/50">{sub}</div>
                    </button>
                  ))}
                </div>
              </div>

              <div className="border-t border-white/10 pt-3">
                <button
                  type="button"
                  onClick={() => setShowAdvanced((v) => !v)}
                  className="flex items-center gap-1 text-[12px] text-white/60 hover:text-white"
                >
                  <AppIcon name={showAdvanced ? 'chevronDown' : 'chevronRight'} className="h-3.5 w-3.5" />
                  高级设置（自定义靓号 / 有效期 / 名额上限）
                </button>
                {showAdvanced ? (
                  <div className="mt-3 grid gap-3 sm:grid-cols-2 text-[12px]">
                    <label className="space-y-1">
                      <span className="text-white/60">自定义靓号（L2+）</span>
                      <input
                        type="text"
                        maxLength={12}
                        value={vanityCode}
                        onChange={(e) => setVanityCode(e.target.value.toUpperCase())}
                        disabled={(quotas?.maxVanity || 0) === 0}
                        placeholder={(quotas?.maxVanity || 0) === 0 ? '升级 L2 后解锁' : '4-12 位字母数字'}
                        className="fos-input w-full font-mono"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-white/60">名额上限（可选）</span>
                      <input
                        type="number"
                        min={1}
                        value={maxRedemptions}
                        onChange={(e) => setMaxRedemptions(e.target.value)}
                        placeholder="不限人数"
                        className="fos-input w-full"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-white/60">有效期至（可选）</span>
                      <input
                        type="date"
                        value={expiresAt}
                        onChange={(e) => setExpiresAt(e.target.value)}
                        className="fos-input w-full"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-white/60">渠道标记（可选）</span>
                      <input
                        type="text"
                        maxLength={64}
                        value={utmSource}
                        onChange={(e) => setUtmSource(e.target.value)}
                        placeholder="如 douyin / wechat"
                        className="fos-input w-full"
                      />
                    </label>
                  </div>
                ) : null}
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <button type="button" disabled={submitting} onClick={() => setModalOpen(false)} className="fos-btn fos-btn-ghost fos-btn-sm">
                  取消
                </button>
                <button type="submit" disabled={submitting} className="fos-btn fos-btn-primary fos-btn-sm">
                  {submitting ? '创建中…' : '立即创建'}
                </button>
              </div>
            </form>
          </div>
        </ViewportDialogLayer>
      ) : null}
    </div>
  )
}
