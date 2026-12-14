'use client'

import { useEffect, useState, type FormEvent } from 'react'
import { Link } from '@/i18n/navigation'
import { FosShell } from '@/components/frameos/FosShell'
import { AppIcon } from '@/components/ui/icons'
import { apiFetch } from '@/lib/api-fetch'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import { notify } from '@/lib/ui/feedback'

interface ApplicationRecord {
  id: string
  contactWechat: string | null
  channelSummary: string
  status: string
  reviewNote: string | null
  createdAt: string
}

export function PartnerApplyClient() {
  const [loading, setLoading] = useState(true)
  const [enrolled, setEnrolled] = useState(false)
  const [application, setApplication] = useState<ApplicationRecord | null>(null)
  const [contactWechat, setContactWechat] = useState('')
  const [channelSummary, setChannelSummary] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    void apiFetch('/api/partner/applications', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { enrolled?: boolean; application?: ApplicationRecord | null } | null) => {
        if (!active || !data) return
        setEnrolled(Boolean(data.enrolled))
        setApplication(data.application || null)
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => { active = false }
  }, [])

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (submitting) return
    setSubmitting(true)
    setError('')
    try {
      const res = await apiFetch('/api/partner/applications', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contactWechat: contactWechat.trim(),
          channelSummary: channelSummary.trim(),
        }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '提交申请失败'))
      const data = (await res.json()) as { application: ApplicationRecord }
      setApplication(data.application)
      notify('合作申请已提交，运营专员将在 1-2 个工作日内审核联系您。', 'success')
    } catch (err) {
      setError(err instanceof Error ? err.message : '提交申请失败')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <FosShell activeKey="partner" titlebarTitle="渠道合作申请">
      <div className="fos-scroll">
        <div className="mx-auto max-w-[680px] space-y-6 px-6 py-10">
          <div>
            <p className="text-[11px] font-medium uppercase tracking-[0.12em] text-indigo-300">LanmiaoTV Partner Program</p>
            <h1 className="mt-1 text-[24px] font-bold text-white">蓝喵TV 教学与渠道合作申请</h1>
            <p className="mt-2 text-[13px] leading-relaxed text-white/60">
              面向 AI 短剧讲师、培训训练营与内容创作者。审核通过后，您现有的默认分享码将自动原位升级，支持按班期创建独立分享码并追踪学员转化。
            </p>
          </div>

          {loading ? (
            <div className="rounded-2xl border border-white/10 bg-[#121622] p-8 text-center text-[13px] text-white/55">
              正在加载申请状态…
            </div>
          ) : enrolled ? (
            <div className="rounded-2xl border border-emerald-400/25 bg-emerald-500/10 p-6 space-y-4">
              <div className="flex items-center gap-2 text-[15px] font-semibold text-emerald-300">
                <AppIcon name="badgeCheck" className="h-5 w-5" />
                您的账号已开通蓝喵推广中心
              </div>
              <p className="text-[13px] text-white/75">
                可直接进入推广中心创建班期分享码、生成海报或查看学员收益。
              </p>
              <Link href={{ pathname: '/partner' }} className="fos-btn fos-btn-primary fos-btn-sm inline-flex">
                进入蓝喵推广中心
              </Link>
            </div>
          ) : application?.status === 'pending' ? (
            <div className="rounded-2xl border border-amber-400/25 bg-amber-500/10 p-6 space-y-3">
              <div className="text-[15px] font-semibold text-amber-200">您的合作申请正在审核中</div>
              <p className="text-[13px] text-white/70">
                提交时间：{new Date(application.createdAt).toLocaleString('zh-CN')} · 联系微信：{application.contactWechat || '-'}
              </p>
              <div className="rounded-lg border border-white/10 bg-black/25 p-3 text-[12px] text-white/70">
                {application.channelSummary}
              </div>
              <p className="text-[12px] text-white/55">
                审核通过后，左侧导航栏将自动出现「推广中心」入口；如有上级机构提供的 P 开头邀请码，也可直接前往{' '}
                <Link href={{ pathname: '/partner' }} className="text-indigo-300 underline">推广中心</Link> 立即绑定开通。
              </p>
            </div>
          ) : (
            <form onSubmit={(e) => void submit(e)} className="rounded-2xl border border-white/10 bg-[#121622] p-6 space-y-4">
              {application?.status === 'rejected' ? (
                <div className="rounded-xl border border-red-400/25 bg-red-500/10 px-4 py-3 text-[12px] text-red-200">
                  上次申请未通过{application.reviewNote ? `（原因：${application.reviewNote}）` : ''}，您可以补充渠道说明后重新提交。
                </div>
              ) : null}

              <label className="block space-y-1.5 text-[13px]">
                <span className="text-white/75">联系微信号</span>
                <input
                  type="text"
                  required
                  maxLength={64}
                  value={contactWechat}
                  onChange={(e) => setContactWechat(e.target.value)}
                  placeholder="用于运营专员联系确认合作细节"
                  className="fos-input w-full"
                />
              </label>

              <label className="block space-y-1.5 text-[13px]">
                <span className="text-white/75">教学课程 / 学员社群 / 传播渠道说明</span>
                <textarea
                  required
                  minLength={10}
                  maxLength={1000}
                  rows={5}
                  value={channelSummary}
                  onChange={(e) => setChannelSummary(e.target.value)}
                  placeholder="请简述您的 AI 短剧课程形式、每期学员规模或自媒体账号（如抖音/小红书/B站/视频号）"
                  className="fos-textarea w-full"
                />
              </label>

              {error ? (
                <div className="rounded-lg border border-red-400/30 bg-red-500/10 px-3 py-2 text-[12px] text-red-200">{error}</div>
              ) : null}

              <div className="flex items-center justify-between pt-2">
                <Link href={{ pathname: '/partner' }} className="text-[12px] text-white/55 hover:text-white">
                  已有机构邀请码？直接去绑定 →
                </Link>
                <button type="submit" disabled={submitting} className="fos-btn fos-btn-primary">
                  {submitting ? '提交中…' : '提交合作申请'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </FosShell>
  )
}
