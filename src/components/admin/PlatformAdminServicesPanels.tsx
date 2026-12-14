'use client'

import type { Dispatch, SetStateAction } from 'react'
import { useEffect, useMemo, useState } from 'react'
import { PlatformAdminCatalogRoutesPanel } from './PlatformAdminCatalogRoutesPanel'
import { PlatformAdminCustomerOverridesPanel } from './PlatformAdminCustomerOverridesPanel'
import { AppIcon } from '@/components/ui/icons'
import { PasswordInput } from '@/components/ui/PasswordInput'
import { AdminHealthBadge, AdminSearch } from '@/components/admin/PlatformAdminShell'
import {
  formatDate,
  formatNumber,
  type AdminServicesSection,
  type HealthRow,
  type ModelViewUser,
  type OpenLuxGroupBindingKey,
  type OpenLuxPricingSnapshotView,
  type ProviderDraft,
  type RuntimeModelCapabilityAndPriceSummary,
  type ServiceConfig,
  type UsageOverview,
} from '@/components/admin/platform-admin-services'
import { formatUsageMoney, MODEL_USAGE_TYPE_LABELS, normalizeModelUsageType } from '@/lib/platform-services/model-type-usage'
import { OPENLUX_TEXT_KEY_GROUPS } from '@/lib/providers/openlux/groups'

function StatusBadge({ health }: { health?: HealthRow }) {
  return <AdminHealthBadge status={health?.status} latencyMs={health?.latencyMs} />
}

type SectionKey = 'connections' | 'models' | 'visibility' | 'storage' | 'usage'
type ProviderKeyFilter = 'all' | 'configured' | 'missing'

const SECTION_ANCHORS: Record<SectionKey, string> = {
  connections: 'service-connections-panel',
  models: 'purpose-models-panel',
  visibility: 'customer-visibility-panel',
  storage: 'asset-storage-panel',
  usage: 'service-usage-panel',
}

type PanelsProps = {
  section?: AdminServicesSection
  config: ServiceConfig
  usage: UsageOverview | null
  modelViewUsers: ModelViewUser[]
  runtimeModelSummaries: Record<string, RuntimeModelCapabilityAndPriceSummary>
  openluxSnapshot: OpenLuxPricingSnapshotView | null
  syncingOpenLux: boolean
  rangeDays: number
  healthMap: Map<string, HealthRow>
  usageByProvider: Map<string, { calls: number; cost: number }>
  providerSecrets: Record<string, string>
  openluxGroupSecrets: Record<string, string>
  storageAccessKey: string
  storageSecretKey: string
  storageCdnAuthKey: string
  probing: string
  markConfig: (updater: (current: ServiceConfig) => ServiceConfig) => void
  updateProvider: (index: number, patch: Partial<ProviderDraft>) => void
  setProviderSecrets: Dispatch<SetStateAction<Record<string, string>>>
  setOpenluxGroupSecrets: Dispatch<SetStateAction<Record<string, string>>>
  setStorageAccessKey: (value: string) => void
  setStorageSecretKey: (value: string) => void
  setStorageCdnAuthKey: (value: string) => void
  setDirty: (value: boolean) => void
  setRangeDays: (value: number) => void
  probe: (targetType: 'provider' | 'storage', targetId: string) => void
  onSyncOpenLux: () => void
}

export function PlatformAdminServicesPanels(props: PanelsProps) {
  const {
    section = 'all',
    config,
    usage,
    modelViewUsers,
    runtimeModelSummaries,
    openluxSnapshot,
    syncingOpenLux,
    rangeDays,
    healthMap,
    usageByProvider,
    providerSecrets,
    openluxGroupSecrets,
    probing,
  } = props
  const showJumpbar = section === 'all'
  const showProviders = section === 'all' || section === 'providers'
  const showModels = section === 'all' || section === 'models'
  const showCustomers = section === 'all' || section === 'customers'
  const showUsage = section === 'all' || section === 'usage'
  const [activeSection, setActiveSection] = useState<SectionKey>('connections')
  const [providerFilter, setProviderFilter] = useState<ProviderKeyFilter>('all')
  const [usagePurpose, setUsagePurpose] = useState('all')
  const [usageSearch, setUsageSearch] = useState('')

  useEffect(() => {
    if (!showJumpbar || typeof IntersectionObserver === 'undefined') return
    const entries = Object.entries(SECTION_ANCHORS) as Array<[SectionKey, string]>
    const elements = entries
      .map(([key, id]) => [key, document.getElementById(id)] as const)
      .filter((pair): pair is readonly [SectionKey, HTMLElement] => Boolean(pair[1]))
    if (!elements.length) return
    const idToKey = new Map(elements.map(([key, el]) => [el.id, key]))
    const observer = new IntersectionObserver(
      (observed) => {
        const visible = observed
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)
        const top = visible[0]
        if (top) {
          const next = idToKey.get(top.target.id)
          if (next) setActiveSection(next)
        }
      },
      { rootMargin: '-120px 0px -58% 0px', threshold: 0.01 },
    )
    for (const [, el] of elements) observer.observe(el)
    return () => observer.disconnect()
  }, [showJumpbar])

  const scrollToSection = (key: SectionKey) => {
    setActiveSection(key)
    const target = document.getElementById(SECTION_ANCHORS[key])
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  const isProviderConfigured = (provider: ProviderDraft) => (
    provider.hasApiKey
    || Boolean(providerSecrets[provider.id]?.trim())
    || (provider.id === 'openlux' && (
      Object.values(provider.groupApiKeyStatus ?? {}).some(Boolean)
      || Object.values(openluxGroupSecrets).some((value) => Boolean(value.trim()))
    ))
  )
  const configuredProviderCount = config.providers.filter(isProviderConfigured).length
  const catalogRoutes = config.catalogRoutes ?? []
  const enabledCatalogRouteCount = catalogRoutes.filter((route) => route.enabled).length
  const customizedCustomerCount = Object.keys(config.customerRouteOverrides ?? {})
    .filter((id) => Object.keys(config.customerRouteOverrides?.[id] ?? {}).length > 0).length
  const storageHealth = healthMap.get('storage:tos')

  const filteredProviders = useMemo(() => {
    return config.providers
      .map((provider, index) => ({ provider, index }))
      .filter(({ provider }) => {
        const configured = isProviderConfigured(provider)
        if (providerFilter === 'configured') return configured
        if (providerFilter === 'missing') return !configured
        return true
      })
  }, [config.providers, openluxGroupSecrets, providerFilter, providerSecrets])

  const normalizedUsageSearch = usageSearch.trim().toLowerCase()
  const usageRows = (usage?.rows ?? []).filter((row) => {
    if (usagePurpose !== 'all' && (usagePurpose === 'agent') !== (row.operation === 'canvas_agent')) return false
    if (!normalizedUsageSearch) return true
    return row.provider.toLowerCase().includes(normalizedUsageSearch)
      || (row.modelKey || '').toLowerCase().includes(normalizedUsageSearch)
      || row.serviceType.toLowerCase().includes(normalizedUsageSearch)
  })

  const jumpItems: Array<{ key: SectionKey; num: string; label: string; meta: string }> = [
    { key: 'connections', num: '01', label: '服务商与密钥', meta: `${configuredProviderCount}/${config.providers.length}` },
    { key: 'models', num: '02', label: '模型与路由表', meta: `已上架 ${enabledCatalogRouteCount}/${catalogRoutes.length}` },
    { key: 'visibility', num: '03', label: '单客例外与白名单', meta: `${customizedCustomerCount} 户例外` },
    { key: 'storage', num: '04', label: '素材存储', meta: storageHealth?.status === 'healthy' ? '正常' : config.storage.hasAccessKey ? '已配' : '待配' },
    { key: 'usage', num: '05', label: '调用用量', meta: `近 ${rangeDays} 天` },
  ]

  return (
    <div className="nori-admin-stack">
      {showJumpbar ? (
        <nav className="nori-admin-jumpbar" aria-label="服务配置分区导航">
          {jumpItems.map((item) => (
            <button
              key={item.key}
              type="button"
              className={`nori-admin-jump-btn${activeSection === item.key ? ' is-active' : ''}`}
              onClick={() => scrollToSection(item.key)}
            >
              <span className="nori-admin-jump-num">{item.num}</span>
              <span>{item.label}</span>
              <span className="nori-admin-jump-meta">{item.meta}</span>
            </button>
          ))}
        </nav>
      ) : null}

      {/* 01 API Connections */}
      {showProviders ? (
        <section id={SECTION_ANCHORS.connections} className="nori-admin-panel" aria-labelledby="service-connections">
          <div className="nori-admin-panel-head">
            <div>
              <span className="nori-admin-step">{showJumpbar ? '01' : '上游服务商'}</span>
              <h2 id="service-connections">服务商与 API 密钥</h2>
              <p>文本、多模态与图片由 OpenLux 统一中转（支持按模型分组配置独立 Key）；视频与语音由 Kuaizi 与 TopenRouter 提供；火山方舟 Ark 提供 S1 视频理解。</p>
            </div>
            <div className="nori-admin-seg" role="group" aria-label="按密钥状态筛选服务商">
              {([
                ['all', '全部', config.providers.length],
                ['configured', '已配置', configuredProviderCount],
                ['missing', '待配置', config.providers.length - configuredProviderCount],
              ] as const).map(([key, label, count]) => (
                <button
                  key={key}
                  type="button"
                  className={`nori-admin-seg-btn${providerFilter === key ? ' is-active' : ''}`}
                  onClick={() => setProviderFilter(key)}
                >
                  {label}<em>{count}</em>
                </button>
              ))}
            </div>
          </div>
          <div className="grid gap-4 p-5 xl:grid-cols-2">
            {filteredProviders.map(({ provider, index }) => {
              const isKuaizi = provider.id === 'kuaizi'
              const isOpenLux = provider.id === 'openlux'
              const isArk = provider.id === 'ark'
              const isTopenrouter = provider.id === 'topenrouter'
              const isBytestream = provider.id === 'bytestream'
              const health = healthMap.get(`provider:${provider.id}`)
              const providerUsage = usageByProvider.get(provider.id)
              const pending = Boolean(providerSecrets[provider.id]?.trim())
              const isProbing = probing === `provider:${provider.id}`
              const providerSummary = isKuaizi
                ? { icon: 'video' as const, description: '视频与语音服务', capabilities: ['视频', '语音合成'] }
                : isOpenLux
                  ? { icon: 'sparklesAlt' as const, description: '文本、多模态与图像中转服务', capabilities: ['文本 LLM', '多模态识图', '文生图', '参考图编辑'] }
                  : isArk
                    ? { icon: 'sparklesAlt' as const, description: '火山方舟 S1 视频理解服务（Doubao Seed 2.1 Pro）', capabilities: ['S1 视频理解', '长视频分段解析'] }
                    : isBytestream
                      ? { icon: 'video' as const, description: '视频服务（Wan 3.0 / HappyWan / Seedance 2.0 & 2.5）', capabilities: ['视频', '首尾帧', '多模态参考'] }
                      : { icon: 'video' as const, description: '视频服务（Seedance 2.5 / Wan 3.0，合同折扣通道）', capabilities: ['视频', '首尾帧', '多模态参考'] }
              return (
                <article key={provider.id} className={`nori-admin-card nori-admin-provider p-4 is-${provider.id}`}>
                  <div className="nori-admin-connection-head">
                    <span className="nori-admin-provider-icon"><AppIcon name={providerSummary.icon} /></span>
                    <div><h3>{provider.name}</h3><p>{providerSummary.description}</p></div>
                    <StatusBadge health={health} />
                  </div>
                  <div className="nori-admin-capabilities">
                    {providerSummary.capabilities.map((item) => <span key={item}>{item}</span>)}
                  </div>
                  <label className="nori-admin-field">
                    <span className="nori-admin-field-label">
                      <span>{isOpenLux ? '主 API Key（图像 / 兜底）' : 'API Key'}</span>
                      <span className={`nori-admin-secret-status ${pending ? 'is-pending' : provider.hasApiKey ? 'is-ok' : 'is-missing'}`}>
                        {pending ? '待保存' : provider.hasApiKey ? '已配置' : '待配置'}
                      </span>
                    </span>
                    <PasswordInput
                      autoComplete="new-password"
                      className="fos-input"
                      value={providerSecrets[provider.id] || ''}
                      placeholder={provider.hasApiKey ? '已安全保存；留空不修改' : '粘贴平台 API Key'}
                      onChange={(event) => {
                        props.setProviderSecrets((current) => ({ ...current, [provider.id]: event.target.value }))
                        props.setDirty(true)
                      }}
                    />
                  </label>
                  {isOpenLux ? (
                    <>
                      <div className="mt-3 rounded-lg border border-sky-400/20 bg-sky-500/[0.06] p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs font-medium text-sky-100">实时报价与分组取价策略</span>
                          <button
                            type="button"
                            className="fos-btn fos-btn-ghost fos-btn-sm"
                            disabled={syncingOpenLux}
                            onClick={props.onSyncOpenLux}
                          >
                            <AppIcon name={syncingOpenLux ? 'loader' : 'refresh'} className={`h-3.5 w-3.5 ${syncingOpenLux ? 'animate-spin' : ''}`} />
                            {syncingOpenLux ? '同步中…' : '立即同步今日报价'}
                          </button>
                        </div>
                        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-white/75">
                          {openluxSnapshot ? (
                            <>
                              <span>同步于 {formatDate(openluxSnapshot.syncedAt)}</span>
                              <span>·</span>
                              <span>汇率 ¥{openluxSnapshot.usdExchangeRate.toFixed(4)}</span>
                              <span>·</span>
                              <span>追踪 {openluxSnapshot.summary.totalTracked} 项（下架 {openluxSnapshot.summary.delistedCount} / 预警 {openluxSnapshot.summary.warningCount}）</span>
                            </>
                          ) : (
                            <span>尚未同步实时报价，当前按兜底静态成本表计算</span>
                          )}
                        </div>
                        <div className="mt-2.5 flex flex-wrap gap-3 text-xs">
                          <label className="flex cursor-pointer items-center gap-1.5">
                            <input
                              type="radio"
                              name="openlux-group-strategy"
                              checked={(provider.openluxGroupStrategy || 'auto-cheapest') !== 'manual'}
                              onChange={() => props.updateProvider(index, { openluxGroupStrategy: 'auto-cheapest' })}
                            />
                            <span>价格优先（自动最低分组，默认）</span>
                          </label>
                          <label className="flex cursor-pointer items-center gap-1.5">
                            <input
                              type="radio"
                              name="openlux-group-strategy"
                              checked={provider.openluxGroupStrategy === 'manual'}
                              onChange={() => props.updateProvider(index, { openluxGroupStrategy: 'manual' })}
                            />
                            <span>手动指定分组</span>
                          </label>
                        </div>
                        {provider.openluxGroupStrategy === 'manual' ? (
                          <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
                            {([
                              ['default', '默认分组（生图/兜底）'],
                              ['aistudio-gemini-3', 'Gemini 3 系列分组'],
                              ['self-deployed', '自部署文本分组（Qwen/DS/Kimi）'],
                              ['claude', 'Claude 系列分组'],
                            ] as Array<[OpenLuxGroupBindingKey, string]>).map(([groupKey, label]) => (
                              <label key={groupKey} className="flex flex-col gap-1 text-[11px]">
                                <span className="text-white/70">{label}</span>
                                <input
                                  type="text"
                                  list="openlux-known-groups"
                                  className="fos-input nori-admin-input-dense"
                                  placeholder="留空按最低组回退"
                                  value={provider.openluxGroupBindings?.[groupKey] || ''}
                                  onChange={(event) => {
                                    const nextBindings = { ...(provider.openluxGroupBindings || {}) }
                                    const val = event.target.value.trim()
                                    if (val) nextBindings[groupKey] = val
                                    else delete nextBindings[groupKey]
                                    props.updateProvider(index, { openluxGroupBindings: nextBindings })
                                  }}
                                />
                              </label>
                            ))}
                            {openluxSnapshot ? (
                              <datalist id="openlux-known-groups">
                                {Object.entries(openluxSnapshot.groupRatios).map(([groupName, ratio]) => (
                                  <option key={groupName} value={groupName}>{`${groupName} (${ratio}x)`}</option>
                                ))}
                              </datalist>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                      <details className="nori-admin-advanced mt-3" open={OPENLUX_TEXT_KEY_GROUPS.some((group) => provider.groupApiKeyStatus?.[group.id] === true || Boolean(openluxGroupSecrets[group.id]?.trim()))}>
                        <summary>
                          <span>高级：按分组覆盖 Key（选填，留空沿用主 Key）</span>
                          <AppIcon name="chevronDown" />
                        </summary>
                        <div className="space-y-2.5 pt-2">
                          {OPENLUX_TEXT_KEY_GROUPS.map((group) => {
                            const groupPending = Boolean(openluxGroupSecrets[group.id]?.trim())
                            const groupSaved = provider.groupApiKeyStatus?.[group.id] === true
                            return (
                              <label key={group.id} className="nori-admin-field">
                                <span className="nori-admin-field-label">
                                  <span>{group.label}</span>
                                  <span className={`nori-admin-secret-status ${groupPending ? 'is-pending' : groupSaved ? 'is-ok' : 'is-missing'}`}>
                                    {groupPending ? '待保存' : groupSaved ? '已配置' : provider.hasApiKey ? '沿用主 Key' : '待配置'}
                                  </span>
                                </span>
                                <PasswordInput
                                  autoComplete="new-password"
                                  className="fos-input"
                                  value={openluxGroupSecrets[group.id] || ''}
                                  placeholder={groupSaved ? '已安全保存；留空不修改' : group.description}
                                  onChange={(event) => {
                                    props.setOpenluxGroupSecrets((current) => ({ ...current, [group.id]: event.target.value }))
                                    props.setDirty(true)
                                  }}
                                />
                              </label>
                            )
                          })}
                        </div>
                      </details>
                    </>
                  ) : null}
                  {(isKuaizi || isTopenrouter) ? (
                    <label className="nori-admin-field mt-3">
                      <span className="nori-admin-field-label">
                        <span>实际采购折扣（相对官方基准价）</span>
                        <span className={`nori-admin-secret-status ${typeof provider.officialDiscountRate === 'number' ? 'is-ok' : ''}`}>
                          {typeof provider.officialDiscountRate === 'number'
                            ? (Math.abs(provider.officialDiscountRate - 1) < 1e-6
                              ? '官方原价 (1.0x)'
                              : `${(provider.officialDiscountRate * 10).toFixed(1).replace(/\.0$/, '')} 折 (×${provider.officialDiscountRate})`)
                            : '沿用内置静态表'}
                        </span>
                      </span>
                      <input
                        type="number"
                        min={0.05}
                        max={2}
                        step={0.05}
                        className="fos-input"
                        value={typeof provider.officialDiscountRate === 'number' ? String(provider.officialDiscountRate) : ''}
                        placeholder={
                          provider.id === 'topenrouter'
                            ? '留空沿用分模型合同价（SD2.5 7折 / Wan3 4.3折 / Prime 5折）'
                            : '留空按静态表；如 0.6 表示 6 折，1 表示官方原价'
                        }
                        onChange={(event) => {
                          const raw = event.target.value.trim()
                          if (!raw) {
                            props.updateProvider(index, { officialDiscountRate: undefined })
                            return
                          }
                          const parsed = Number.parseFloat(raw)
                          if (Number.isFinite(parsed)) {
                            props.updateProvider(index, { officialDiscountRate: parsed })
                          }
                        }}
                      />
                      <span className="mt-1 block text-[11px] nori-admin-muted">
                        对 Seedance 2.5/2.0/Fast/Mini 与 Wan 3.0 严格按官方基准价 × 此折扣算进货成本，保存后联动刷新对外定价表。
                      </span>
                    </label>
                  ) : null}
                  {isKuaizi ? (
                    <>
                      <label className="nori-admin-field mt-3">
                        <span className="nori-admin-field-label"><span>素材组 ID</span><span className="nori-admin-muted">选填</span></span>
                        <input
                          className="fos-input"
                          value={provider.assetGroupId || ''}
                          placeholder="用于 Kuaizi 素材归属"
                          onChange={(event) => props.updateProvider(index, { assetGroupId: event.target.value.trim() })}
                        />
                      </label>
                      <label className="nori-admin-field mt-3">
                        <span className="nori-admin-field-label"><span>Seedance 2.5 国际版 EP (kzep)</span><span className="nori-admin-muted">选填</span></span>
                        <input
                          className="fos-input"
                          value={provider.seedance25IntlKzep || ''}
                          placeholder="例如 kzep_xxxxxxxxxx_xxxxxx"
                          onChange={(event) => props.updateProvider(index, { seedance25IntlKzep: event.target.value.trim() })}
                        />
                      </label>
                    </>
                  ) : null}
                  <div className="nori-admin-provider-foot">
                    <span className="nori-admin-url-chip" title={provider.baseUrl}>{provider.baseUrl}</span>
                    <button
                      type="button"
                      className="fos-btn fos-btn-ghost fos-btn-sm shrink-0"
                      disabled={isProbing}
                      onClick={() => props.probe('provider', provider.id)}
                    >
                      {isProbing ? <AppIcon name="loader" className="h-3.5 w-3.5 animate-spin" /> : null}
                      {isProbing ? '检测中' : '检测连接'}
                    </button>
                  </div>
                  <p className="nori-admin-subtle mt-2">
                    {health?.message || '保存密钥后可检测连接'} · {providerUsage ? `${providerUsage.calls} 次 · ${formatUsageMoney(providerUsage.cost)}` : '暂无用量'}
                  </p>
                </article>
              )
            })}
            {filteredProviders.length === 0 ? (
              <div className="col-span-full nori-admin-empty">当前筛选条件下暂无服务商</div>
            ) : null}
          </div>
        </section>
      ) : null}

      {/* 02 Unified Catalog Routes Table */}
      {showModels ? (
        <PlatformAdminCatalogRoutesPanel
          config={config}
          runtimeModelSummaries={runtimeModelSummaries}
          openluxSnapshot={openluxSnapshot}
          syncingOpenLux={syncingOpenLux}
          providerSecrets={providerSecrets}
          showJumpbar={showJumpbar}
          markConfig={props.markConfig}
          onSyncOpenLux={props.onSyncOpenLux}
        />
      ) : null}

      {/* 03 Sparse Per-Customer Route Overrides & Internal Whitelist */}
      {showCustomers ? (
        <PlatformAdminCustomerOverridesPanel
          config={config}
          modelViewUsers={modelViewUsers}
          providerSecrets={providerSecrets}
          showJumpbar={showJumpbar}
          markConfig={props.markConfig}
        />
      ) : null}

      {/* 04 Asset Storage & 05 Usage */}
      {showUsage ? (
        <>
          <section id={SECTION_ANCHORS.storage} className="nori-admin-panel" aria-labelledby="asset-storage">
            <div className="nori-admin-panel-head">
              <div>
                <span className="nori-admin-step">{showJumpbar ? '04' : '对象存储'}</span>
                <div className="flex items-center gap-2.5">
                  <h2 id="asset-storage">素材存储</h2>
                  <StatusBadge health={storageHealth} />
                </div>
                <p>TOS 只用于保存生成素材，不是模型 API。密钥留空表示不修改。</p>
              </div>
              <button
                type="button"
                className="fos-btn fos-btn-ghost fos-btn-sm"
                disabled={probing === 'storage:tos'}
                onClick={() => props.probe('storage', 'tos')}
              >
                {probing === 'storage:tos' ? <AppIcon name="loader" className="h-3.5 w-3.5 animate-spin" /> : null}
                {probing === 'storage:tos' ? '检测中' : '检测存储'}
              </button>
            </div>
            <div className="nori-admin-storage-strip">
              <div className="nori-admin-storage-kv"><span>Bucket</span><strong title={config.storage.bucket}>{config.storage.bucket || '未配置'}</strong></div>
              <div className="nori-admin-storage-kv"><span>Region</span><strong>{config.storage.region || '—'}</strong></div>
              <div className="nori-admin-storage-kv"><span>CDN 加速</span><strong title={config.storage.cdnDomain || '未启用（直连/中转 TOS）'}>{config.storage.cdnDomain || '未启用'}</strong></div>
              <div className="nori-admin-storage-kv">
                <span>访问凭证</span>
                <div className="flex items-center gap-1.5 pt-0.5">
                  <span className={`nori-admin-secret-status ${props.storageAccessKey.trim() ? 'is-pending' : config.storage.hasAccessKey ? 'is-ok' : 'is-missing'}`}>
                    AK {props.storageAccessKey.trim() ? '待保存' : config.storage.hasAccessKey ? '已配' : '缺失'}
                  </span>
                  <span className={`nori-admin-secret-status ${props.storageSecretKey.trim() ? 'is-pending' : config.storage.hasSecretKey ? 'is-ok' : 'is-missing'}`}>
                    SK {props.storageSecretKey.trim() ? '待保存' : config.storage.hasSecretKey ? '已配' : '缺失'}
                  </span>
                  {config.storage.cdnAuthType === 'volc-type-a' ? (
                    <span className={`nori-admin-secret-status ${props.storageCdnAuthKey.trim() ? 'is-pending' : config.storage.hasCdnAuthKey ? 'is-ok' : 'is-missing'}`}>
                      CDN {props.storageCdnAuthKey.trim() ? '待保存' : config.storage.hasCdnAuthKey ? '已配' : '缺失'}
                    </span>
                  ) : null}
                </div>
              </div>
            </div>
            <details className="nori-admin-advanced" open={!config.storage.hasAccessKey || !config.storage.hasSecretKey || !config.storage.cdnDomain}>
              <summary>存储连接、CDN 加速与高级设置<AppIcon name="chevronDown" /></summary>
              <div className="nori-admin-panel-body grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                {([['endpoint', 'Endpoint'], ['publicEndpoint', 'Public Endpoint'], ['region', 'Region'], ['bucket', 'Bucket']] as const).map(([field, label]) => (
                  <label key={field} className="nori-admin-field">
                    {label}
                    <input
                      className="fos-input"
                      value={config.storage[field]}
                      onChange={(event) => props.markConfig((current) => ({ ...current, storage: { ...current.storage, [field]: event.target.value } }))}
                    />
                  </label>
                ))}
                <label className="nori-admin-field">
                  CDN 加速域名（视频/图片读直连）
                  <input
                    className="fos-input"
                    value={config.storage.cdnDomain || ''}
                    placeholder="https://media.lanmiaoai.com"
                    onChange={(event) => props.markConfig((current) => ({ ...current, storage: { ...current.storage, cdnDomain: event.target.value } }))}
                  />
                </label>
                <label className="nori-admin-field">
                  CDN URL 鉴权方式
                  <select
                    className="fos-input"
                    value={config.storage.cdnAuthType || 'none'}
                    onChange={(event) => props.markConfig((current) => ({
                      ...current,
                      storage: {
                        ...current.storage,
                        cdnAuthType: event.target.value === 'volc-type-a' ? 'volc-type-a' : 'none',
                      },
                    }))}
                  >
                    <option value="none">无签名（Referer 防盗链 / 公开加速）</option>
                    <option value="volc-type-a">火山 CDN Type A URL 鉴权</option>
                  </select>
                </label>
                <label className="nori-admin-field">
                  CDN 鉴权密钥（Type A）
                  <PasswordInput
                    autoComplete="new-password"
                    className="fos-input"
                    value={props.storageCdnAuthKey}
                    placeholder={config.storage.hasCdnAuthKey ? '已配置；留空不修改' : '开启 Type A 时填写主密钥'}
                    onChange={(event) => { props.setStorageCdnAuthKey(event.target.value); props.setDirty(true) }}
                  />
                </label>
                <label className="nori-admin-field">
                  AccessKey ID
                  <PasswordInput
                    autoComplete="new-password"
                    className="fos-input"
                    value={props.storageAccessKey}
                    placeholder={config.storage.hasAccessKey ? '已配置；留空不修改' : '请输入 AccessKey ID'}
                    onChange={(event) => { props.setStorageAccessKey(event.target.value); props.setDirty(true) }}
                  />
                </label>
                <label className="nori-admin-field">
                  SecretAccessKey
                  <PasswordInput
                    autoComplete="new-password"
                    className="fos-input"
                    value={props.storageSecretKey}
                    placeholder={config.storage.hasSecretKey ? '已配置；留空不修改' : '请输入 SecretAccessKey'}
                    onChange={(event) => { props.setStorageSecretKey(event.target.value); props.setDirty(true) }}
                  />
                </label>
              </div>
            </details>
          </section>

          <section id={SECTION_ANCHORS.usage} className="nori-admin-panel" aria-labelledby="service-usage">
            <div className="nori-admin-panel-head">
              <div>
                <span className="nori-admin-step">{showJumpbar ? '05' : '调用对账'}</span>
                <h2 id="service-usage">调用用量</h2>
                <p>只读统计；按实际服务类型分别计价。</p>
              </div>
              <select
                aria-label="用量时间范围"
                className="fos-input nori-admin-input-dense w-auto"
                value={rangeDays}
                onChange={(event) => props.setRangeDays(Number(event.target.value))}
              >
                <option value={7}>近 7 天</option>
                <option value={30}>近 30 天</option>
                <option value={90}>近 90 天</option>
              </select>
            </div>
            <div className="nori-admin-metrics nori-admin-metrics--compact is-usage nori-admin-usage-metrics">
              {[
                ['调用', formatNumber(usage?.summary.calls || 0)],
                ['成功', formatNumber(usage?.summary.success || 0)],
                ['失败', formatNumber(usage?.summary.failed || 0)],
                ...((usage?.summary.byType || []).map((row) => [`${row.label}模型`, formatUsageMoney(row.cost)] as const)),
              ].map(([label, value]) => (
                <div key={String(label)} className="nori-admin-metric">
                  <span className="text-[12px] nori-admin-muted">{label}</span>
                  <strong>{value}</strong>
                </div>
              ))}
            </div>
            <div className="nori-admin-panel-body">
              <p className="nori-admin-subtle">按服务商对账 · 金额为按上游定价估算的成本，不等于向用户收取的积分</p>
            </div>
            <div className="nori-admin-table-wrap">
              <table className="nori-admin-table" aria-label="按服务商对账">
                <thead>
                  <tr><th>服务商</th><th>调用</th><th>失败</th><th>视频(次 / 秒 / 成本)</th><th>其它成本</th><th>合计成本</th></tr>
                </thead>
                <tbody>
                  {usage?.byProvider.length ? usage.byProvider.map((row) => {
                    const video = row.byType.filter((item) => normalizeModelUsageType(item.serviceType) === 'video')
                    const videoCalls = video.reduce((total, item) => total + item.calls, 0)
                    const videoUnits = video.reduce((total, item) => total + item.units, 0)
                    const videoCost = video.reduce((total, item) => total + item.cost, 0)
                    return (
                      <tr key={row.provider}>
                        <td className="font-medium">{row.provider}</td>
                        <td>{row.calls}</td>
                        <td className={row.failed ? 'nori-admin-danger-text' : 'nori-admin-muted'}>{row.failed}</td>
                        <td>{videoCalls ? `${videoCalls} 次 / ${videoUnits} 秒 / ${formatUsageMoney(videoCost)}` : '—'}</td>
                        <td>{formatUsageMoney(row.cost - videoCost)}</td>
                        <td><strong>{formatUsageMoney(row.cost)}</strong></td>
                      </tr>
                    )
                  }) : <tr><td colSpan={6} className="nori-admin-empty">暂无已采集的服务用量</td></tr>}
                </tbody>
              </table>
            </div>
            <div className="nori-admin-subbar">
              <label className="nori-admin-subbar-field">
                <span>用途</span>
                <select
                  aria-label="用途"
                  className="fos-input nori-admin-input-dense w-auto"
                  value={usagePurpose}
                  onChange={(event) => setUsagePurpose(event.target.value)}
                >
                  <option value="all">全部</option>
                  <option value="agent">喵导</option>
                  <option value="other">其他</option>
                </select>
              </label>
              <div className="nori-admin-filter-row">
                <span className="text-[11.5px] nori-admin-muted">共 {usageRows.length} 条明细</span>
                <AdminSearch value={usageSearch} onChange={setUsageSearch} placeholder="筛选服务商或模型" />
              </div>
            </div>
            <div className="nori-admin-table-wrap">
              <table className="nori-admin-table min-w-[900px]">
                <thead>
                  <tr><th>服务</th><th>模型</th><th>用途 / 类型</th><th>调用</th><th>失败</th><th>输入 Token</th><th>输出 Token</th><th>金额</th><th>平均耗时</th><th>最近使用</th></tr>
                </thead>
                <tbody>
                  {usageRows.length ? usageRows.map((row) => {
                    const type = normalizeModelUsageType(row.serviceType)
                    return (
                      <tr key={`${row.provider}-${row.modelKey}-${row.serviceType}-${row.operation}`}>
                        <td className="font-medium">{row.provider}</td>
                        <td className="nori-admin-muted">{row.modelKey || row.serviceType}</td>
                        <td>{row.operation === 'canvas_agent' ? '喵导' : type ? MODEL_USAGE_TYPE_LABELS[type] : row.serviceType}</td>
                        <td>{row.calls}</td>
                        <td className={row.failed ? 'nori-admin-danger-text' : 'nori-admin-muted'}>{row.failed}</td>
                        <td>{row.inputTokens}</td>
                        <td>{row.outputTokens}</td>
                        <td><strong>{formatUsageMoney(row.cost)}</strong></td>
                        <td>{row.averageLatencyMs == null ? '—' : `${row.averageLatencyMs}ms`}</td>
                        <td className="nori-admin-muted">{formatDate(row.lastUsedAt)}</td>
                      </tr>
                    )
                  }) : <tr><td colSpan={10} className="nori-admin-empty">暂无已采集的服务用量</td></tr>}
                </tbody>
              </table>
            </div>
          </section>
        </>
      ) : null}
    </div>
  )
}
