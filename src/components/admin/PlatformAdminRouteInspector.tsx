'use client'

import { useState } from 'react'
import { AppIcon } from '@/components/ui/icons'
import { apiFetch } from '@/lib/api-fetch'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import type { CatalogModelType } from '@/components/admin/platform-admin-services'

interface InspectEffectiveRow {
  modelKey: string
  displayName: string
  runtimeModelKey: string
  isDefault: boolean
  retailMultiplier: number
  capabilityText: string
  upstreamPriceText: string
  retailCnyText: string
  retailPointsText: string
  source: 'override' | 'global' | 'internal' | 'team'
}

interface InspectResult {
  query: string
  user: { id: string; name: string; phone?: string | null; role: string; workspaceOwnerId?: string | null } | null
  candidates: Array<{ id: string; name: string; role: string }>
  mode: 'team_mapped' | 'internal_debug' | 'customer_override' | 'global_default' | null
  effectiveByType: Record<CatalogModelType, InspectEffectiveRow[]> | null
}

const TYPE_LABELS: Record<CatalogModelType, string> = {
  video: '视频',
  image: '图片',
  llm: '文本',
  audio: '语音',
}

const MODE_LABELS: Record<NonNullable<InspectResult['mode']>, string> = {
  team_mapped: '团队子账号白标映射',
  internal_debug: '内部直连调试视图',
  customer_override: '单客例外覆写',
  global_default: '全站默认路由',
}

export function PlatformAdminRouteInspector() {
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<InspectResult | null>(null)

  const runInspect = async (overrideQuery?: string) => {
    const q = (overrideQuery ?? query).trim()
    if (!q) return
    setLoading(true)
    setError('')
    try {
      const res = await apiFetch(`/api/admin/services/inspect-user?q=${encodeURIComponent(q)}`, { cache: 'no-store' })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '诊断客户路由失败'))
      setResult(await res.json() as InspectResult)
    } catch (err) {
      setError(err instanceof Error ? err.message : '诊断客户路由失败')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <input
          type="text"
          aria-label="按用户名诊断客户生效路由"
          className="fos-input nori-admin-input-dense w-[200px]"
          placeholder="输入用户名诊断生效路由（如 wangcheng）"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter') void runInspect() }}
        />
        <button
          type="button"
          className="fos-btn fos-btn-ghost fos-btn-sm"
          disabled={loading || !query.trim()}
          onClick={() => void runInspect()}
        >
          <AppIcon name={loading ? 'loader' : 'search'} className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          诊断路由
        </button>
      </div>

      {error ? (
        <div className="nori-admin-alert is-warn mb-0">
          <div className="nori-admin-alert-body">{error}</div>
        </div>
      ) : null}

      {result ? (
        <div className="rounded-lg border border-white/10 bg-white/[0.03] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <strong>
                诊断结果：{result.user ? `${result.user.name}（${result.user.id}）` : `未找到「${result.query}」`}
              </strong>
              {result.mode ? <span className="nori-admin-mini-badge is-route">{MODE_LABELS[result.mode]}</span> : null}
              {result.candidates.length > 1 ? (
                <span className="nori-admin-muted">
                  其他匹配：
                  {result.candidates.filter((c) => c.id !== result.user?.id).slice(0, 3).map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      className="ml-1.5 underline"
                      onClick={() => { setQuery(c.id); void runInspect(c.id) }}
                    >
                      {c.name}
                    </button>
                  ))}
                </span>
              ) : null}
            </div>
            <button type="button" className="fos-btn fos-btn-ghost fos-btn-sm" onClick={() => setResult(null)}>
              关闭
            </button>
          </div>

          {result.effectiveByType ? (
            <div className="mt-2.5 grid gap-2 md:grid-cols-2">
              {(['video', 'image', 'llm', 'audio'] as const).map((type) => {
                const list = result.effectiveByType?.[type] || []
                return (
                  <div key={type} className="rounded border border-white/10 bg-black/20 p-2 text-[11.5px]">
                    <div className="mb-1 font-medium text-white/85">{TYPE_LABELS[type]}（{list.length} 个生效）</div>
                    {list.length === 0 ? (
                      <div className="nori-admin-muted">当前无可用模型</div>
                    ) : (
                      <ul className="space-y-1">
                        {list.map((row) => (
                          <li key={`${row.modelKey}:${row.runtimeModelKey}`} className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-white">{row.displayName}</span>
                            {row.isDefault ? <span className="nori-admin-mini-badge is-route">默认</span> : null}
                            <span className="nori-admin-muted">→ <code>{row.runtimeModelKey}</code></span>
                            <span className="nori-admin-muted">· {row.retailCnyText}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )
              })}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
