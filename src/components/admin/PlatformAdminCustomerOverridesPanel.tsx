'use client'

import { useMemo, useState } from 'react'
import { AppIcon, ShieldCheck } from '@/components/ui/icons'
import { AdminSearch } from '@/components/admin/PlatformAdminShell'
import {
  MODEL_TYPE_LABELS,
  PROVIDER_DISPLAY_NAMES,
  modelKey,
  type CatalogModelType,
  type CustomerRouteOverrideEntry,
  type ModelDraft,
  type ModelViewUser,
  type ServiceConfig,
} from '@/components/admin/platform-admin-services'

function roleLabel(role: string): string {
  if (role === 'super_admin') return '超级管理员'
  if (role === 'admin' || role === 'ADMIN') return '团队主账号'
  return '普通账号'
}

export function PlatformAdminCustomerOverridesPanel(props: {
  config: ServiceConfig
  modelViewUsers: ModelViewUser[]
  providerSecrets: Record<string, string>
  showJumpbar?: boolean
  markConfig: (updater: (current: ServiceConfig) => ServiceConfig) => void
}) {
  const { config, modelViewUsers, providerSecrets, showJumpbar, markConfig } = props
  const [selectedUserId, setSelectedUserId] = useState('')
  const [addUserPick, setAddUserPick] = useState('')
  const [addUserManual, setAddUserManual] = useState('')
  const [typeFilter, setTypeFilter] = useState<'all' | CatalogModelType>('all')
  const [onlyOverridden, setOnlyOverridden] = useState(false)
  const [routeSearch, setRouteSearch] = useState('')
  const [internalPick, setInternalPick] = useState('')
  const [internalInput, setInternalInput] = useState('')

  const catalogRoutes = useMemo(() => config.catalogRoutes ?? [], [config.catalogRoutes])
  const overridesMap = useMemo(() => config.customerRouteOverrides ?? {}, [config.customerRouteOverrides])
  const internalUserIds = useMemo(() => config.internalModelViewUserIds ?? [], [config.internalModelViewUserIds])
  const userById = useMemo(() => new Map(modelViewUsers.map((user) => [user.id, user])), [modelViewUsers])

  const modelsByType = useMemo(() => {
    const grouped: Record<CatalogModelType, ModelDraft[]> = { video: [], image: [], llm: [], audio: [] }
    for (const model of config.models) {
      if (model.type === 'video' || model.type === 'image' || model.type === 'llm' || model.type === 'audio') {
        grouped[model.type].push(model)
      }
    }
    return grouped
  }, [config.models])

  const customizedUserIds = useMemo(() => {
    const ids = Object.keys(overridesMap).filter((id) => Object.keys(overridesMap[id] ?? {}).length > 0)
    if (selectedUserId && !ids.includes(selectedUserId)) ids.unshift(selectedUserId)
    return ids
  }, [overridesMap, selectedUserId])

  const activeUserId = selectedUserId || customizedUserIds[0] || ''
  const activeOverrides = activeUserId ? (overridesMap[activeUserId] ?? {}) : {}

  const addableCustomerUsers = useMemo(
    () => modelViewUsers.filter((user) => !user.workspaceOwnerId && user.role !== 'super_admin' && !internalUserIds.includes(user.id)),
    [modelViewUsers, internalUserIds],
  )
  const selectableInternalUsers = useMemo(
    () => modelViewUsers.filter((user) => !user.workspaceOwnerId && !internalUserIds.includes(user.id)),
    [modelViewUsers, internalUserIds],
  )

  const readinessForTarget = (targetKey: string): { ready: boolean; reason?: string } => {
    if (!targetKey) return { ready: false, reason: '未选通道' }
    const [providerId] = targetKey.split('::')
    const provider = config.providers.find((item) => item.id === providerId)
    const hasKey = Boolean(provider?.hasApiKey || providerSecrets[providerId]?.trim())
    if (!hasKey) return { ready: false, reason: '未配密钥' }
    if (targetKey === 'kuaizi::doubao-seedance-2-5-260628-intl' && !provider?.seedance25IntlKzep?.trim()) {
      return { ready: false, reason: '未配 EP' }
    }
    return { ready: true }
  }

  const updateCustomerOverride = (
    userId: string,
    routeKey: string,
    updater: (prev: CustomerRouteOverrideEntry | undefined) => CustomerRouteOverrideEntry | undefined,
  ) => {
    markConfig((current) => {
      const nextAll = { ...(current.customerRouteOverrides ?? {}) }
      const nextUser = { ...(nextAll[userId] ?? {}) }
      const updated = updater(nextUser[routeKey])
      if (!updated || Object.keys(updated).length === 0) {
        delete nextUser[routeKey]
      } else {
        nextUser[routeKey] = updated
      }
      if (Object.keys(nextUser).length === 0) {
        delete nextAll[userId]
      } else {
        nextAll[userId] = nextUser
      }
      return { ...current, customerRouteOverrides: nextAll }
    })
  }

  const clearCustomerOverrides = (userId: string) => {
    markConfig((current) => {
      const nextAll = { ...(current.customerRouteOverrides ?? {}) }
      delete nextAll[userId]
      return { ...current, customerRouteOverrides: nextAll }
    })
    if (selectedUserId === userId) setSelectedUserId('')
  }

  const addInternalViewer = (rawId: string) => {
    const id = rawId.trim()
    if (!id || internalUserIds.includes(id) || internalUserIds.length >= 100) return
    markConfig((current) => ({
      ...current,
      internalModelViewUserIds: [...(current.internalModelViewUserIds ?? []), id],
    }))
    setInternalInput('')
    setInternalPick('')
  }

  const removeInternalViewer = (id: string) => {
    markConfig((current) => ({
      ...current,
      internalModelViewUserIds: (current.internalModelViewUserIds ?? []).filter((item) => item !== id),
    }))
  }

  const normalizedSearch = routeSearch.trim().toLowerCase()
  const filteredRoutes = useMemo(
    () => catalogRoutes
      .filter((route) => typeFilter === 'all' || route.type === typeFilter)
      .filter((route) => !onlyOverridden || Boolean(activeOverrides[route.key]))
      .filter((route) => !normalizedSearch || route.displayName.toLowerCase().includes(normalizedSearch) || route.key.toLowerCase().includes(normalizedSearch)),
    [catalogRoutes, typeFilter, onlyOverridden, activeOverrides, normalizedSearch],
  )

  const formatTargetLabel = (targetKey: string) => {
    if (!targetKey) return '未绑定'
    const found = config.models.find((m) => modelKey(m) === targetKey)
    if (!found) return targetKey
    return `${PROVIDER_DISPLAY_NAMES[found.provider] || found.provider} · ${found.name || found.modelId}`
  }

  return (
    <div id="customer-visibility-panel" className="space-y-4">
      <div className="nori-admin-view-banner is-standalone">
        <div className="nori-admin-view-card is-customer">
          <span className="nori-admin-view-icon"><AppIcon name="eye" className="h-4 w-4" /></span>
          <div className="nori-admin-view-copy">
            <div className="nori-admin-view-title">
              <strong>全站默认已收束至「模型与路由」</strong>
              <span className="nori-admin-pill is-customer"><i />全站已上架 {catalogRoutes.filter((r) => r.enabled).length}/{catalogRoutes.length}</span>
            </div>
            <p>所有普通客户默认直接继承「模型与路由」中的开关、名称与供应商。本页仅用于配置极少数大客户的单客例外覆写及内部直连白名单。</p>
          </div>
        </div>
        <div className="nori-admin-view-card is-internal">
          <span className="nori-admin-view-icon"><ShieldCheck className="h-4 w-4" /></span>
          <div className="nori-admin-view-copy">
            <div className="nori-admin-view-title">
              <strong>内部直连调试白名单</strong>
              <span className="nori-admin-pill is-internal"><i />{internalUserIds.length} 人</span>
            </div>
            <p>白名单内账号可直接看到全部已配密钥的原始供应商底层模型，便于研发压测与对比画质。</p>
          </div>
        </div>
      </div>

      <section className="nori-admin-panel" aria-labelledby="customer-overrides-title">
        <div className="nori-admin-panel-head">
          <div>
            <span className="nori-admin-step">{showJumpbar ? '03-A' : '单客例外'}</span>
            <h2 id="customer-overrides-title">单客例外覆写（稀疏配置）</h2>
            <p>仅填写想单独覆盖的模型项（启停 / 供应商 / 展示名），未填项自动继承全站默认路由并自动覆盖该主账号名下全部子账号。</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="选择要添加单客例外的客户主账号"
              className="fos-input nori-admin-input-dense min-w-[220px]"
              value={addUserPick}
              onChange={(event) => {
                const id = event.target.value
                setAddUserPick('')
                if (id) setSelectedUserId(id)
              }}
            >
              <option value="">+ 选择客户主账号添加例外…</option>
              {addableCustomerUsers.map((user) => (
                <option key={user.id} value={user.id}>
                  {`${user.name}${user.subAccountCount ? `（含 ${user.subAccountCount} 子账号）` : ''} · ${user.id.slice(0, 8)}`}
                </option>
              ))}
            </select>
            <input
              type="text"
              aria-label="手动输入客户 User ID"
              className="fos-input nori-admin-input-dense w-[170px]"
              placeholder="或输入 User ID 回车"
              value={addUserManual}
              onChange={(event) => setAddUserManual(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && addUserManual.trim()) {
                  setSelectedUserId(addUserManual.trim())
                  setAddUserManual('')
                }
              }}
            />
          </div>
        </div>

        <div className="nori-admin-panel-body">
          {customizedUserIds.length === 0 ? (
            <div className="nori-admin-empty">当前暂无单客例外配置，全站所有客户均使用「模型与路由」中的全局默认路由。</div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {customizedUserIds.map((userId) => {
                    const user = userById.get(userId)
                    const count = Object.keys(overridesMap[userId] ?? {}).length
                    const isActive = userId === activeUserId
                    return (
                      <button
                        key={userId}
                        type="button"
                        className={`nori-admin-seg-btn${isActive ? ' is-active' : ''}`}
                        onClick={() => setSelectedUserId(userId)}
                      >
                        {user ? user.name : userId.slice(0, 8)}
                        {count > 0 ? ` (${count})` : ' (待配)'}
                      </button>
                    )
                  })}
                </div>
                {activeUserId ? (
                  <button
                    type="button"
                    className="fos-btn fos-btn-ghost fos-btn-sm text-rose-300"
                    onClick={() => clearCustomerOverrides(activeUserId)}
                  >
                    恢复该客户全部继承全局
                  </button>
                ) : null}
              </div>

              {activeUserId ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="nori-admin-seg">
                      {(['all', 'video', 'image', 'llm', 'audio'] as const).map((t) => (
                        <button
                          key={t}
                          type="button"
                          className={`nori-admin-seg-btn${typeFilter === t ? ' is-active' : ''}`}
                          onClick={() => setTypeFilter(t)}
                        >
                          {t === 'all' ? '全部' : MODEL_TYPE_LABELS[t]}
                        </button>
                      ))}
                    </div>
                    <div className="flex items-center gap-2">
                      <label className="flex cursor-pointer items-center gap-1.5 text-xs text-white/80">
                        <input type="checkbox" checked={onlyOverridden} onChange={(e) => setOnlyOverridden(e.target.checked)} />
                        仅看已覆写
                      </label>
                      <AdminSearch value={routeSearch} onChange={setRouteSearch} placeholder="搜索模型" />
                    </div>
                  </div>

                  <div className="nori-admin-table-wrap">
                    <table className="nori-admin-table">
                      <thead>
                        <tr>
                          <th style={{ width: '24%' }}>模型与全局状态</th>
                          <th style={{ width: '24%' }}>单客启停覆写</th>
                          <th style={{ width: '30%' }}>单客底层供应商覆写</th>
                          <th style={{ width: '22%' }}>单客展示名覆写</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredRoutes.map((route) => {
                          const ov = activeOverrides[route.key]
                          const visMode = ov?.enabled === true ? 'show' : ov?.enabled === false ? 'hide' : 'inherit'
                          const effectiveEnabled = ov?.enabled ?? route.enabled
                          const effectiveTarget = ov?.targetModelKey || route.targetModelKey
                          const cred = readinessForTarget(effectiveTarget)
                          return (
                            <tr key={route.key} className={ov ? 'is-customized' : undefined}>
                              <td>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <strong className="text-[12.5px] text-white">{route.displayName}</strong>
                                  <span className="nori-admin-mini-badge">{MODEL_TYPE_LABELS[route.type]}</span>
                                  {ov ? <span className="nori-admin-mini-badge is-route">已覆写</span> : null}
                                </div>
                                <div className="mt-1 text-[11px] nori-admin-muted">
                                  全局：{route.enabled ? 'ON' : 'OFF'} · {formatTargetLabel(route.targetModelKey)}
                                </div>
                              </td>
                              <td>
                                <div className="nori-admin-vis-seg">
                                  {([['inherit', '继承'], ['show', '开启'], ['hide', '关闭']] as const).map(([mode, label]) => (
                                    <button
                                      key={mode}
                                      type="button"
                                      className={`nori-admin-vis-btn is-${mode}${visMode === mode ? ' is-active' : ''}`}
                                      onClick={() => updateCustomerOverride(activeUserId, route.key, (prev) => {
                                        const next = { ...(prev ?? {}) }
                                        if (mode === 'inherit') delete next.enabled
                                        else next.enabled = mode === 'show'
                                        return next
                                      })}
                                    >
                                      {label}
                                    </button>
                                  ))}
                                </div>
                              </td>
                              <td>
                                <select
                                  className="fos-input nori-admin-input-dense w-full"
                                  value={ov?.targetModelKey || ''}
                                  onChange={(event) => {
                                    const val = event.target.value
                                    updateCustomerOverride(activeUserId, route.key, (prev) => {
                                      const next = { ...(prev ?? {}) }
                                      if (!val) delete next.targetModelKey
                                      else next.targetModelKey = val
                                      return next
                                    })
                                  }}
                                >
                                  <option value="">继承全局（{formatTargetLabel(route.targetModelKey)}）</option>
                                  {modelsByType[route.type].map((opt) => {
                                    const key = modelKey(opt)
                                    const optCred = readinessForTarget(key)
                                    const label = `${PROVIDER_DISPLAY_NAMES[opt.provider] || opt.provider} · ${opt.name || opt.modelId}`
                                    return (
                                      <option key={key} value={key}>
                                        {optCred.ready ? `● ${label}` : `⚠ ${label}（${optCred.reason}）`}
                                      </option>
                                    )
                                  })}
                                </select>
                                {effectiveEnabled && !cred.ready ? (
                                  <div className="mt-1"><span className="nori-admin-mini-badge is-warn">⚠ {cred.reason}</span></div>
                                ) : null}
                              </td>
                              <td>
                                <input
                                  type="text"
                                  maxLength={48}
                                  className="fos-input nori-admin-input-dense w-full"
                                  placeholder={`继承（${route.displayName}）`}
                                  value={ov?.displayName || ''}
                                  onChange={(event) => {
                                    const val = event.target.value
                                    updateCustomerOverride(activeUserId, route.key, (prev) => {
                                      const next = { ...(prev ?? {}) }
                                      if (!val.trim()) delete next.displayName
                                      else next.displayName = val
                                      return next
                                    })
                                  }}
                                />
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : null}
            </div>
          )}
        </div>
      </section>

      <section className="nori-admin-panel" aria-labelledby="internal-whitelist-title">
        <div className="nori-admin-panel-head">
          <div>
            <span className="nori-admin-step">{showJumpbar ? '03-B' : '内部白名单'}</span>
            <h2 id="internal-whitelist-title">内部直连调试白名单</h2>
            <p>名单内内部账号（如 caoshuang）及其未配团队映射的子账号，可直选所有已配密钥的原始供应商模型（最多 100 个）。</p>
          </div>
          <span className="nori-admin-pill is-internal"><i />已添加 {internalUserIds.length} 人</span>
        </div>
        <div className="nori-admin-panel-body">
          <div className="flex flex-wrap gap-2">
            {internalUserIds.length > 0 ? internalUserIds.map((userId) => {
              const user = userById.get(userId)
              return (
                <span key={userId} className="nori-admin-viewer-chip">
                  <span className="nori-admin-viewer-avatar" aria-hidden="true">{(user?.name || userId).slice(0, 1).toUpperCase()}</span>
                  <strong>{user ? `${user.name}（${roleLabel(user.role)}）` : '账号'}</strong>
                  <code className="text-[10.5px] opacity-65">{userId}</code>
                  <button type="button" className="nori-admin-viewer-remove" aria-label={`移除 ${user?.name || userId}`} onClick={() => removeInternalViewer(userId)}>×</button>
                </span>
              )
            }) : <span className="text-[11.5px] nori-admin-muted">暂未配置内部白名单。</span>}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {selectableInternalUsers.length > 0 ? (
              <select
                aria-label="选择要加入内部白名单的账号"
                className="fos-input nori-admin-input-dense w-auto min-w-[240px]"
                value={internalPick}
                onChange={(event) => { if (event.target.value) addInternalViewer(event.target.value) }}
              >
                <option value="">从管理员/主账号快速添加…</option>
                {selectableInternalUsers.map((user) => (
                  <option key={user.id} value={user.id}>
                    {`${user.name}（${roleLabel(user.role)}）· ${user.id.slice(0, 8)}`}
                  </option>
                ))}
              </select>
            ) : null}
            <input
              type="text"
              aria-label="输入内部视图账号 User ID"
              className="fos-input nori-admin-input-dense w-auto min-w-[200px]"
              placeholder="或手动输入 User ID"
              value={internalInput}
              onChange={(event) => setInternalInput(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); addInternalViewer(internalInput) } }}
            />
            <button
              type="button"
              className="fos-btn fos-btn-ghost fos-btn-sm"
              disabled={!internalInput.trim() || internalUserIds.includes(internalInput.trim()) || internalUserIds.length >= 100}
              onClick={() => addInternalViewer(internalInput)}
            >
              <AppIcon name="plus" className="h-3.5 w-3.5" />
              添加
            </button>
          </div>
        </div>
      </section>
    </div>
  )
}
