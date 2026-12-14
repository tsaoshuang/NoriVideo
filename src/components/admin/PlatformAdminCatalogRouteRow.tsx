'use client'

import {
  PROVIDER_DISPLAY_NAMES,
  computeRouteRetailPreview,
  modelKey,
  type CatalogModelType,
  type ModelDraft,
  type PlatformModelRouteEntry,
  type RouteFixedRetailPrice,
  type RoutePricingHealth,
  type RoutePricingMode,
  type RuntimeModelCapabilityAndPriceSummary,
} from '@/components/admin/platform-admin-services'

const HEALTH_BADGE_STYLES: Record<RoutePricingHealth, { dot: string; cls: string }> = {
  parity: { dot: '🔵', cls: 'border-sky-400/35 bg-sky-500/15 text-sky-200' },
  healthy: { dot: '🟢', cls: 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200' },
  thin: { dot: '🟡', cls: 'border-amber-400/35 bg-amber-500/15 text-amber-200' },
  danger: { dot: '🔴', cls: 'border-rose-400/45 bg-rose-500/20 text-rose-200' },
}

function buildDefaultFixedPrice(
  type: CatalogModelType,
  summary: RuntimeModelCapabilityAndPriceSummary | undefined,
): RouteFixedRetailPrice {
  if (type === 'llm') {
    return {
      inputPerMillionCny: Math.max(0.1, Math.round((summary?.sampleInputCny ?? 2) * 100) / 100),
      outputPerMillionCny: Math.max(0.1, Math.round((summary?.sampleOutputCny ?? 10) * 100) / 100),
    }
  }
  if (type === 'audio') {
    return {
      flatCny: Math.max(0.001, Math.round((summary?.sampleUpstreamCny ?? 0.01) * 10_000) / 10_000),
    }
  }
  return {
    flatCny: Math.max(0.01, Math.round((summary?.sampleUpstreamCny ?? 0.1) * 100) / 100),
  }
}

export function PlatformAdminCatalogRouteRow(props: {
  route: PlatformModelRouteEntry
  index: number
  total: number
  tabLabel: string
  options: ModelDraft[]
  summary: RuntimeModelCapabilityAndPriceSummary | undefined
  readinessForTarget: (targetKey: string) => { ready: boolean; reason?: string }
  onMove: (direction: -1 | 1) => void
  onPatch: (patch: Partial<PlatformModelRouteEntry>) => void
  onSetDefault: () => void
  onDelete: () => void
}) {
  const { route, index, total, tabLabel, options, summary, readinessForTarget, onMove, onPatch, onSetDefault, onDelete } = props
  const cred = readinessForTarget(route.targetModelKey)
  const effectiveMode: RoutePricingMode = route.pricingMode === 'fixed' && route.type !== 'video' ? 'fixed' : 'multiplier'
  const effectiveMult = route.retailMultiplier ?? 1
  const preview = computeRouteRetailPreview(summary, {
    type: route.type,
    pricingMode: effectiveMode,
    retailMultiplier: effectiveMult,
    fixedRetailPrice: route.fixedRetailPrice,
  })
  const healthStyle = HEALTH_BADGE_STYLES[preview.health]
  const isCustom = route.key.startsWith('nori::m_')

  return (
    <tr>
      <td>
        <div className="flex items-center gap-1">
          <button type="button" className="fos-btn fos-btn-ghost fos-btn-sm px-1.5" title="上移" disabled={index === 0} onClick={() => onMove(-1)}>↑</button>
          <button type="button" className="fos-btn fos-btn-ghost fos-btn-sm px-1.5" title="下移" disabled={index === total - 1} onClick={() => onMove(1)}>↓</button>
        </div>
      </td>
      <td>
        <input
          type="text"
          aria-label={`${route.key} 对客展示名`}
          className="fos-input nori-admin-input-dense w-full"
          maxLength={48}
          value={route.displayName}
          onChange={(e) => onPatch({ displayName: e.target.value })}
        />
        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] nori-admin-muted">
          <code>{route.key}</code>
          {route.badge ? (
            <span className="rounded border border-sky-400/30 bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-sky-200">{route.badge}</span>
          ) : null}
          {summary?.capabilityText ? <span>· {summary.capabilityText}</span> : null}
        </div>
      </td>
      <td>
        <select
          aria-label={`${route.displayName} 底层供应商通道`}
          className="fos-input nori-admin-input-dense w-full"
          value={route.targetModelKey}
          onChange={(e) => onPatch({ targetModelKey: e.target.value })}
        >
          <option value="">未绑定通道（不可启用）</option>
          {options
            .filter((option) => route.key === 'nori::doubao-seed-2-1-pro' || option.provider !== 'ark')
            .map((option) => {
            const key = modelKey(option)
            const optCred = readinessForTarget(key)
            const label = `${PROVIDER_DISPLAY_NAMES[option.provider] || option.provider} · ${option.name || option.modelId}`
            return (
              <option key={key} value={key}>
                {optCred.ready ? `● ${label}` : `⚠ ${label}（${optCred.reason}）`}
              </option>
            )
          })}
        </select>
        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className="text-white/80">成本：{summary?.upstreamPriceText || '未定价'}</span>
          {summary?.costOriginText ? (
            <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-white/75">{summary.costOriginText}</span>
          ) : null}
          {summary?.pricingWarning === 'TOKEN_METERED_IMAGE' ? (
            <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-200">按 Token 生图 · 建议切 -c</span>
          ) : null}
          {route.enabled && !cred.ready ? (
            <span className="nori-admin-mini-badge is-warn">⚠ {cred.reason}（保存将拦截）</span>
          ) : null}
        </div>
      </td>
      <td>
        <div className="flex flex-wrap items-center gap-1.5">
          {route.type !== 'video' ? (
            <div className="inline-flex rounded-md border border-white/15 bg-white/[0.03] p-0.5 text-[11px]">
              <button
                type="button"
                className={`rounded px-1.5 py-0.5 ${effectiveMode === 'multiplier' ? 'bg-sky-500/30 text-white' : 'text-white/60'}`}
                onClick={() => onPatch({ pricingMode: 'multiplier', fixedRetailPrice: undefined })}
              >
                倍率
              </button>
              <button
                type="button"
                className={`rounded px-1.5 py-0.5 ${effectiveMode === 'fixed' ? 'bg-sky-500/30 text-white' : 'text-white/60'}`}
                onClick={() => onPatch({
                  pricingMode: 'fixed',
                  fixedRetailPrice: route.fixedRetailPrice || buildDefaultFixedPrice(route.type, summary),
                })}
              >
                固定价
              </button>
            </div>
          ) : null}
          {effectiveMode === 'multiplier' ? (
            <div className="flex items-center gap-1">
              <input
                type="number"
                aria-label={`${route.displayName} 对外倍率`}
                className="fos-input nori-admin-input-dense w-[68px]"
                min={1}
                max={10}
                step={0.1}
                value={effectiveMult}
                onChange={(e) => {
                  const num = Number.parseFloat(e.target.value)
                  onPatch({
                    pricingMode: 'multiplier',
                    retailMultiplier: Number.isFinite(num) ? Math.min(10, Math.max(1, num)) : 1,
                  })
                }}
              />
              <span className="text-xs nori-admin-muted">x</span>
            </div>
          ) : route.type === 'llm' ? (
            <div className="flex items-center gap-1 text-[11px]">
              <span className="nori-admin-muted">入</span>
              <input
                type="number"
                aria-label={`${route.displayName} 固定输入价`}
                className="fos-input nori-admin-input-dense w-[62px]"
                min={0.1}
                max={500}
                step={0.1}
                value={route.fixedRetailPrice?.inputPerMillionCny ?? ''}
                onChange={(e) => {
                  const num = Number.parseFloat(e.target.value)
                  onPatch({
                    pricingMode: 'fixed',
                    fixedRetailPrice: {
                      ...(route.fixedRetailPrice || {}),
                      inputPerMillionCny: Number.isFinite(num) ? num : undefined,
                    },
                  })
                }}
              />
              <span className="nori-admin-muted">出</span>
              <input
                type="number"
                aria-label={`${route.displayName} 固定输出价`}
                className="fos-input nori-admin-input-dense w-[62px]"
                min={0.1}
                max={500}
                step={0.1}
                value={route.fixedRetailPrice?.outputPerMillionCny ?? ''}
                onChange={(e) => {
                  const num = Number.parseFloat(e.target.value)
                  onPatch({
                    pricingMode: 'fixed',
                    fixedRetailPrice: {
                      ...(route.fixedRetailPrice || {}),
                      outputPerMillionCny: Number.isFinite(num) ? num : undefined,
                    },
                  })
                }}
              />
            </div>
          ) : (
            <div className="flex items-center gap-1 text-[11px]">
              <span className="nori-admin-muted">¥</span>
              <input
                type="number"
                aria-label={`${route.displayName} 固定单价`}
                className="fos-input nori-admin-input-dense w-[74px]"
                min={route.type === 'audio' ? 0.001 : 0.01}
                max={100}
                step={route.type === 'audio' ? 0.001 : 0.01}
                value={route.fixedRetailPrice?.flatCny ?? ''}
                onChange={(e) => {
                  const num = Number.parseFloat(e.target.value)
                  onPatch({
                    pricingMode: 'fixed',
                    fixedRetailPrice: { flatCny: Number.isFinite(num) ? num : undefined },
                  })
                }}
              />
            </div>
          )}
        </div>
      </td>
      <td>
        <div className="text-xs font-medium text-white/95">{preview.retailCnyText}</div>
        <div className="mt-0.5 text-[11px] nori-admin-muted">{preview.retailPointsText}</div>
        <span className={`mt-1 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${healthStyle.cls}`}>
          <span>{healthStyle.dot}</span>
          <span>{preview.healthLabel}</span>
        </span>
      </td>
      <td>
        <input
          type="radio"
          name={`default-route-${route.type}`}
          aria-label={`设 ${route.displayName} 为${tabLabel}默认`}
          checked={route.isDefault === true}
          disabled={!route.enabled}
          onChange={onSetDefault}
        />
      </td>
      <td>
        <input
          type="checkbox"
          role="switch"
          aria-label={`启用 ${route.displayName}`}
          checked={route.enabled}
          onChange={(e) => onPatch({
            enabled: e.target.checked,
            ...(e.target.checked ? {} : { isDefault: undefined }),
          })}
        />
      </td>
      <td>
        {isCustom ? (
          <button
            type="button"
            className="fos-btn fos-btn-ghost fos-btn-sm text-rose-300"
            title="删除自定义路由"
            onClick={onDelete}
          >
            删
          </button>
        ) : null}
      </td>
    </tr>
  )
}
