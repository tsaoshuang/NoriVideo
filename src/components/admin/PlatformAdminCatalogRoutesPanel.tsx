'use client'

import { useMemo, useState } from 'react'
import { CanvasAgentSettings } from './CanvasAgentSettings'
import { PlatformAdminCatalogRouteRow } from './PlatformAdminCatalogRouteRow'
import { PlatformAdminOpenLuxSyncBar } from './PlatformAdminOpenLuxSyncBar'
import { PlatformAdminRouteInspector } from './PlatformAdminRouteInspector'
import { AppIcon } from '@/components/ui/icons'
import { AdminSearch } from '@/components/admin/PlatformAdminShell'
import {
  PROVIDER_DISPLAY_NAMES,
  modelKey,
  type CatalogModelType,
  type ModelDraft,
  type OpenLuxPricingSnapshotView,
  type PlatformModelRouteEntry,
  type RuntimeModelCapabilityAndPriceSummary,
  type ServiceConfig,
} from '@/components/admin/platform-admin-services'

type TabKey = CatalogModelType | 'agent'

const TAB_LABELS: Record<TabKey, string> = {
  video: '视频',
  image: '图片',
  llm: '文本',
  audio: '语音',
  agent: '喵导 Agent',
}

function makeCustomRouteKey(): string {
  const bytes = new Uint8Array(3)
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < 3; i += 1) bytes[i] = Math.floor(Math.random() * 256)
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `nori::m_${hex}`
}

export function PlatformAdminCatalogRoutesPanel(props: {
  config: ServiceConfig
  runtimeModelSummaries: Record<string, RuntimeModelCapabilityAndPriceSummary>
  openluxSnapshot: OpenLuxPricingSnapshotView | null
  syncingOpenLux: boolean
  providerSecrets: Record<string, string>
  showJumpbar?: boolean
  markConfig: (updater: (current: ServiceConfig) => ServiceConfig) => void
  onSyncOpenLux: () => void
}) {
  const { config, runtimeModelSummaries, openluxSnapshot, syncingOpenLux, providerSecrets, showJumpbar, markConfig, onSyncOpenLux } = props
  const [activeTab, setActiveTab] = useState<TabKey>('video')
  const [onlyEnabled, setOnlyEnabled] = useState(false)
  const [search, setSearch] = useState('')
  const [adding, setAdding] = useState(false)
  const [newName, setNewName] = useState('')
  const [newTarget, setNewTarget] = useState('')
  const [newMultiplier, setNewMultiplier] = useState('1.0')

  const routes = useMemo(() => config.catalogRoutes ?? [], [config.catalogRoutes])
  const modelsByType = useMemo(() => {
    const grouped: Record<CatalogModelType, ModelDraft[]> = { video: [], image: [], llm: [], audio: [] }
    for (const model of config.models) {
      if (model.type === 'video' || model.type === 'image' || model.type === 'llm' || model.type === 'audio') {
        grouped[model.type].push(model)
      }
    }
    return grouped
  }, [config.models])

  const readinessForTarget = (targetKey: string): { ready: boolean; reason?: string } => {
    if (!targetKey) return { ready: false, reason: '未选通道' }
    const [providerId] = targetKey.split('::')
    const provider = config.providers.find((item) => item.id === providerId)
    const hasKey = Boolean(
      provider?.hasApiKey
      || providerSecrets[providerId]?.trim()
      || (providerId === 'openlux' && Object.values(provider?.groupApiKeyStatus ?? {}).some(Boolean)),
    )
    if (!hasKey) return { ready: false, reason: '未配密钥' }
    if (targetKey === 'kuaizi::doubao-seedance-2-5-260628-intl' && !provider?.seedance25IntlKzep?.trim()) {
      return { ready: false, reason: '未配 EP' }
    }
    return { ready: true }
  }

  const countsByType = useMemo(() => {
    const counts: Record<CatalogModelType, { enabled: number; total: number }> = {
      video: { enabled: 0, total: 0 },
      image: { enabled: 0, total: 0 },
      llm: { enabled: 0, total: 0 },
      audio: { enabled: 0, total: 0 },
    }
    for (const route of routes) {
      counts[route.type].total += 1
      if (route.enabled) counts[route.type].enabled += 1
    }
    return counts
  }, [routes])

  const updateRoutes = (updater: (list: PlatformModelRouteEntry[]) => PlatformModelRouteEntry[]) => {
    markConfig((current) => ({
      ...current,
      catalogRoutes: updater(current.catalogRoutes ?? []),
    }))
  }

  const patchRoute = (key: string, patch: Partial<PlatformModelRouteEntry>) => {
    updateRoutes((list) => list.map((item) => (item.key === key ? { ...item, ...patch } : item)))
  }

  const setDefaultRoute = (type: CatalogModelType, key: string) => {
    updateRoutes((list) => list.map((item) => {
      if (item.type !== type) return item
      return item.key === key ? { ...item, isDefault: true } : { ...item, isDefault: undefined }
    }))
  }

  const moveRoute = (type: CatalogModelType, key: string, direction: -1 | 1) => {
    updateRoutes((list) => {
      const sameType = list.filter((item) => item.type === type).sort((a, b) => a.sortOrder - b.sortOrder)
      const idx = sameType.findIndex((item) => item.key === key)
      const nextIdx = idx + direction
      if (idx < 0 || nextIdx < 0 || nextIdx >= sameType.length) return list
      const swapped = [...sameType]
      const [moved] = swapped.splice(idx, 1)
      swapped.splice(nextIdx, 0, moved)
      const orderByKey = new Map(swapped.map((item, order) => [item.key, order]))
      return list.map((item) => (orderByKey.has(item.key) ? { ...item, sortOrder: orderByKey.get(item.key)! } : item))
    })
  }

  const applyBatchMultiplier = (multiplier: number, scope: 'tab' | 'all') => {
    const safe = Math.round(Math.min(10, Math.max(1, multiplier)) * 100) / 100
    updateRoutes((list) => list.map((item) => {
      if (scope === 'tab' && item.type !== activeTab) return item
      return {
        ...item,
        pricingMode: 'multiplier',
        retailMultiplier: safe,
        fixedRetailPrice: undefined,
      }
    }))
  }

  const handleAddRoute = () => {
    if (activeTab === 'agent') return
    const trimmedName = newName.trim().slice(0, 48)
    if (!trimmedName) return
    const maxOrder = routes.filter((item) => item.type === activeTab).reduce((acc, item) => Math.max(acc, item.sortOrder), -1)
    const parsedMult = Number.parseFloat(newMultiplier)
    const retailMultiplier = Number.isFinite(parsedMult) && parsedMult >= 1 && parsedMult <= 10
      ? Math.round(parsedMult * 100) / 100
      : 1
    const targetReady = newTarget ? readinessForTarget(newTarget).ready : false
    const created: PlatformModelRouteEntry = {
      key: makeCustomRouteKey(),
      type: activeTab,
      displayName: trimmedName,
      targetModelKey: newTarget,
      enabled: Boolean(newTarget && targetReady),
      sortOrder: maxOrder + 1,
      pricingMode: 'multiplier',
      retailMultiplier,
    }
    updateRoutes((list) => [...list, created])
    setNewName('')
    setNewTarget('')
    setNewMultiplier('1.0')
    setAdding(false)
  }

  const normalizedSearch = search.trim().toLowerCase()
  const activeTypeRoutes = useMemo(() => {
    if (activeTab === 'agent') return []
    return routes
      .filter((item) => item.type === activeTab)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .filter((item) => (!onlyEnabled || item.enabled))
      .filter((item) => {
        if (!normalizedSearch) return true
        return item.displayName.toLowerCase().includes(normalizedSearch)
          || item.key.toLowerCase().includes(normalizedSearch)
          || item.targetModelKey.toLowerCase().includes(normalizedSearch)
      })
  }, [activeTab, routes, onlyEnabled, normalizedSearch])

  const blockedEnabledCount = routes.filter((item) => item.enabled && !readinessForTarget(item.targetModelKey).ready).length

  return (
    <section id="purpose-models-panel" className="nori-admin-panel" aria-labelledby="catalog-routes-title">
      <div className="nori-admin-panel-head">
        <div>
          <span className="nori-admin-step">{showJumpbar ? '02' : '唯一真相表'}</span>
          <h2 id="catalog-routes-title">对外模型与定价表</h2>
          <p>真实进货成本（OpenLux 价格优先最低组 / 官方视频价 × 供应商折扣）× 对外供应倍率（当前默认 1.0x 平价），支持切换固定价与防倒挂保护。</p>
        </div>
        {activeTab !== 'agent' ? (
          <button type="button" className="fos-btn fos-btn-primary fos-btn-sm" onClick={() => setAdding((open) => !open)}>
            <AppIcon name="plus" className="h-3.5 w-3.5" />
            新增对客模型
          </button>
        ) : null}
      </div>

      <PlatformAdminOpenLuxSyncBar
        snapshot={openluxSnapshot}
        syncing={syncingOpenLux}
        activeTabLabel={TAB_LABELS[activeTab]}
        showBatchMultiplier={activeTab !== 'agent'}
        onSync={onSyncOpenLux}
        onApplyBatchMultiplier={applyBatchMultiplier}
      />

      <div className="border-b border-white/10 px-5 py-3">
        <PlatformAdminRouteInspector />
      </div>

      {blockedEnabledCount > 0 ? (
        <div className="px-5 pt-3">
          <div className="nori-admin-alert is-warn mb-0">
            <div className="nori-admin-alert-body">
              <AppIcon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
              <span>当前有 {blockedEnabledCount} 条已启用的路由指向了未配密钥/未配 EP 的底层通道，请切换供应商或关闭开关后再保存。</span>
            </div>
          </div>
        </div>
      ) : null}

      <div className="nori-admin-panel-body">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="nori-admin-seg" role="tablist" aria-label="模型模态标签页">
            {(['video', 'image', 'llm', 'audio', 'agent'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={activeTab === tab}
                className={`nori-admin-seg-btn${activeTab === tab ? ' is-active' : ''}`}
                onClick={() => { setActiveTab(tab); setAdding(false) }}
              >
                {TAB_LABELS[tab]}{tab === 'agent' ? '' : ` (${countsByType[tab].enabled}/${countsByType[tab].total})`}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {activeTab !== 'agent' ? (
              <label className="flex cursor-pointer items-center gap-1.5 text-xs text-white/80">
                <input type="checkbox" checked={onlyEnabled} onChange={(e) => setOnlyEnabled(e.target.checked)} />
                仅看已启用
              </label>
            ) : null}
            <AdminSearch value={search} onChange={setSearch} placeholder="搜索名称、键或供应商" />
          </div>
        </div>

        {adding && activeTab !== 'agent' ? (
          <div className="mb-3 flex flex-wrap items-end gap-2 rounded-lg border border-sky-400/30 bg-sky-500/10 p-3">
            <label className="flex flex-col gap-1 text-xs">
              <span>对客模型名（1–48 字）</span>
              <input
                type="text"
                className="fos-input nori-admin-input-dense w-[180px]"
                placeholder={`如：可灵 V3（${TAB_LABELS[activeTab]}）`}
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs">
              <span>底层供应商通道</span>
              <select
                className="fos-input nori-admin-input-dense min-w-[240px]"
                value={newTarget}
                onChange={(e) => setNewTarget(e.target.value)}
              >
                <option value="">请选择底层模型…</option>
                {modelsByType[activeTab]
                  .filter((option) => activeTab !== 'llm' || option.provider !== 'ark')
                  .map((option) => {
                  const key = modelKey(option)
                  const cred = readinessForTarget(key)
                  const label = `${PROVIDER_DISPLAY_NAMES[option.provider] || option.provider} · ${option.name || option.modelId}`
                  return (
                    <option key={key} value={key}>
                      {cred.ready ? `● ${label}` : `⚠ ${label}（${cred.reason}）`}
                    </option>
                  )
                })}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs">
              <span>对外倍率（x）</span>
              <input
                type="number"
                min={1}
                max={10}
                step={0.1}
                className="fos-input nori-admin-input-dense w-[88px]"
                value={newMultiplier}
                onChange={(e) => setNewMultiplier(e.target.value)}
              />
            </label>
            <button type="button" className="fos-btn fos-btn-primary fos-btn-sm" disabled={!newName.trim()} onClick={handleAddRoute}>
              确认新增
            </button>
            <button type="button" className="fos-btn fos-btn-ghost fos-btn-sm" onClick={() => setAdding(false)}>
              取消
            </button>
          </div>
        ) : null}

        {activeTab === 'agent' ? (
          <CanvasAgentSettings config={config} markConfig={markConfig} query={search} />
        ) : (
          <div className="nori-admin-table-wrap">
            <table className="nori-admin-table min-w-[960px]">
              <thead>
                <tr>
                  <th style={{ width: 64 }}>排序</th>
                  <th style={{ width: '21%' }}>对客模型名</th>
                  <th style={{ width: '27%' }}>底层供应商通道与进货成本</th>
                  <th style={{ width: '22%' }}>对外定价（倍率 / 固定价）</th>
                  <th style={{ width: '16%' }}>实收与健康度</th>
                  <th style={{ width: 52 }}>默认</th>
                  <th style={{ width: 60 }}>启用</th>
                  <th style={{ width: 44 }} />
                </tr>
              </thead>
              <tbody>
                {activeTypeRoutes.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="nori-admin-empty">当前筛选条件下没有模型路由</td>
                  </tr>
                ) : activeTypeRoutes.map((route, idx) => (
                  <PlatformAdminCatalogRouteRow
                    key={route.key}
                    route={route}
                    index={idx}
                    total={activeTypeRoutes.length}
                    tabLabel={TAB_LABELS[route.type]}
                    options={modelsByType[route.type]}
                    summary={runtimeModelSummaries[route.targetModelKey]}
                    readinessForTarget={readinessForTarget}
                    onMove={(dir) => moveRoute(route.type, route.key, dir)}
                    onPatch={(patch) => patchRoute(route.key, patch)}
                    onSetDefault={() => setDefaultRoute(route.type, route.key)}
                    onDelete={() => updateRoutes((list) => list.filter((item) => item.key !== route.key))}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  )
}
