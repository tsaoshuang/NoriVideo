'use client'

import React, { useState, useCallback } from 'react'
import { AppIcon } from '@/components/ui/icons'
import type { AppIconName } from '@/components/ui/icons'
import { ModelCapabilityDropdown } from '@/components/ui/config-modals/ModelCapabilityDropdown'
import type { CapabilityValue, ModelCapabilities } from '@/lib/model-config-contract'
import { MAX_WORKFLOW_CONCURRENCY } from '@/lib/workflow-concurrency'

// ---------- types ----------
type ModelType = 'llm' | 'image' | 'video' | 'audio' | 'lipsync' | 'voicedesign'

interface ModelOption {
    modelKey: string
    modelId: string
    capabilities?: ModelCapabilities
}

type DefaultModelField =
    | 'analysisModel'
    | 'characterModel'
    | 'locationModel'
    | 'storyboardModel'
    | 'editModel'
    | 'videoModel'
    | 'audioModel'
    | 'lipSyncModel'
    | 'voiceDesignModel'

interface DefaultModelCardsProps {
    t: (key: string) => string
    defaultModels: {
        analysisModel?: string
        characterModel?: string
        locationModel?: string
        storyboardModel?: string
        editModel?: string
        videoModel?: string
        audioModel?: string
        lipSyncModel?: string
        voiceDesignModel?: string
    }
    getEnabledModelsByType: (type: ModelType) => ModelOption[]
    parseModelKey: (key: string | undefined | null) => { provider: string; modelId: string } | null
    encodeModelKey: (provider: string, modelId: string) => string
    updateDefaultModel: (field: string, value: string, capFields?: Array<{ field: string; options: CapabilityValue[] }>) => void
    batchUpdateDefaultModels: (fields: string[], value: string, capFields?: Array<{ field: string; options: CapabilityValue[] }>) => void
    extractCapabilityFieldsFromModel: (
        caps: Record<string, unknown> | undefined,
        modelType: string,
    ) => Array<{ field: string; options: CapabilityValue[] }>
    toCapabilityFieldLabel: (field: string) => string
    capabilityDefaults: Record<string, Record<string, CapabilityValue>>
    updateCapabilityDefault: (modelKey: string, field: string, value: CapabilityValue | null) => void
    parseBySample: (input: string, sample: CapabilityValue) => CapabilityValue
    workflowConcurrency: { analysis: number; image: number; video: number }
    workflowConcurrencyCap?: number
    canEditWorkspaceModels?: boolean
    handleWorkflowConcurrencyChange: (field: 'analysis' | 'image' | 'video', rawValue: string) => void
}

// ---------- helpers ----------
function isRecord(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value)
}
function isCapabilityValue(value: unknown): value is CapabilityValue {
    return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
}

function resolveModel(
    field: DefaultModelField,
    modelType: ModelType,
    defaultModels: DefaultModelCardsProps['defaultModels'],
    getEnabledModelsByType: DefaultModelCardsProps['getEnabledModelsByType'],
    parseModelKey: DefaultModelCardsProps['parseModelKey'],
    encodeModelKey: DefaultModelCardsProps['encodeModelKey'],
) {
    const options = getEnabledModelsByType(modelType)
    const currentKey = defaultModels[field]
    const parsed = parseModelKey(currentKey)
    const normalizedKey = parsed ? encodeModelKey(parsed.provider, parsed.modelId) : ''
    const current = normalizedKey ? options.find((option) => option.modelKey === normalizedKey) ?? null : null
    return { options, normalizedKey, current }
}

function computeCapabilityFields(current: ModelOption | null, modelType: keyof ModelCapabilities) {
    if (!current || !current.capabilities) return [] as Array<{ field: string; options: CapabilityValue[] }>
    const namespace = current.capabilities[modelType]
    if (!isRecord(namespace)) return [] as Array<{ field: string; options: CapabilityValue[] }>
    return Object.entries(namespace)
        .filter(([key, value]) => key.endsWith('Options') && Array.isArray(value) && value.every(isCapabilityValue) && value.length > 0)
        .map(([key, value]) => ({
            field: key.slice(0, -'Options'.length),
            options: value as CapabilityValue[],
        }))
}

// ---------- sub-components ----------

/** Smart model selector: ModelCapabilityDropdown for llm/image/video, native select for others */
function SmartSelector({
    field,
    modelType,
    options,
    normalizedKey,
    current,
    placeholder,
    props,
}: {
    field: DefaultModelField
    modelType: ModelType
    options: ModelOption[]
    normalizedKey: string
    current: ModelOption | null
    placeholder: string
    props: DefaultModelCardsProps
}) {
    const capabilityFields = computeCapabilityFields(current, modelType as keyof ModelCapabilities)

    if (modelType === 'video' || modelType === 'image' || modelType === 'llm') {
        return (
            <ModelCapabilityDropdown
                models={options.map((opt) => ({
                    value: opt.modelKey,
                    label: opt.modelId,
                }))}
                value={normalizedKey || undefined}
                onModelChange={(newModelKey) => {
                    if (props.canEditWorkspaceModels === false) return
                    const newModel = options.find((opt) => opt.modelKey === newModelKey)
                    const newCapFields = props.extractCapabilityFieldsFromModel(
                        newModel?.capabilities as Record<string, unknown> | undefined,
                        modelType,
                    )
                    props.updateDefaultModel(field, newModelKey, newCapFields)
                }}
                capabilityFields={capabilityFields.map((d) => ({
                    ...d,
                    label: props.toCapabilityFieldLabel(d.field),
                }))}
                capabilityOverrides={
                    current
                        ? Object.fromEntries(
                            capabilityFields
                                .filter((d) => props.capabilityDefaults[current.modelKey]?.[d.field] !== undefined)
                                .map((d) => [d.field, props.capabilityDefaults[current.modelKey][d.field]])
                        )
                        : {}
                }
                onCapabilityChange={(capField, rawValue, sample) => {
                    if (props.canEditWorkspaceModels === false || !current) return
                    if (!rawValue) {
                        props.updateCapabilityDefault(current.modelKey, capField, null)
                        return
                    }
                    props.updateCapabilityDefault(current.modelKey, capField, props.parseBySample(rawValue, sample))
                }}
                placeholder={placeholder}
            />
        )
    }

    // Native select for audio / lipsync / voicedesign
    return (
        <div className="relative">
            <select
                value={normalizedKey}
                disabled={props.canEditWorkspaceModels === false}
                onChange={(event) => {
                    if (props.canEditWorkspaceModels === false) return
                    props.updateDefaultModel(field, event.target.value)
                }}
                className="glass-input-base w-full appearance-none px-3 py-2 text-[13px] rounded-xl outline-none transition-all text-[var(--glass-text-primary)] disabled:cursor-not-allowed disabled:opacity-60"
            >
                <option value="">{placeholder}</option>
                {options.map((option, index) => (
                    <option key={`${option.modelKey}-${index}`} value={option.modelKey}>
                        {option.modelId}
                    </option>
                ))}
            </select>
            <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center px-2 text-[var(--glass-text-tertiary)]">
                <AppIcon name="chevronDown" className="h-4 w-4" />
            </div>
        </div>
    )
}

function ConcurrencyInlineControl({
    field,
    label,
    value,
    cap,
    onChange,
}: {
    field: 'analysis' | 'image' | 'video'
    label: string
    value: number
    cap: number
    onChange: (field: 'analysis' | 'image' | 'video', rawValue: string) => void
}) {
    return (
        <div className="flex items-center justify-end gap-1.5 flex-wrap">
            <span className="text-[10px] font-medium text-[var(--glass-text-secondary)] whitespace-nowrap">
                {label}
            </span>
            <span
                data-testid={`concurrency-cap-pill-${field}`}
                className="rounded-md border border-[var(--glass-stroke-base)] bg-white/[0.04] px-1.5 py-0.5 text-[10px] text-[var(--glass-text-tertiary)] tabular-nums whitespace-nowrap"
            >
                默认5 · 上限{cap}
            </span>
            <input
                type="number"
                aria-label={`${label}（上限 ${cap}）`}
                data-testid={`concurrency-input-${field}`}
                min={1}
                max={cap}
                step={1}
                value={value}
                onChange={(event) => onChange(field, event.target.value)}
                className="glass-input-base h-6 w-12 px-1.5 py-0 text-[11px]"
            />
        </div>
    )
}

// ---------- main component ----------

export function DefaultModelCards(allProps: DefaultModelCardsProps) {
    const {
        t,
        defaultModels,
        getEnabledModelsByType,
        parseModelKey,
        encodeModelKey,
        extractCapabilityFieldsFromModel,
        workflowConcurrency,
        workflowConcurrencyCap,
        canEditWorkspaceModels,
        handleWorkflowConcurrencyChange,
    } = allProps
    const effectiveCap = Math.max(1, Math.min(MAX_WORKFLOW_CONCURRENCY, workflowConcurrencyCap ?? MAX_WORKFLOW_CONCURRENCY))
    const modelEditEnabled = canEditWorkspaceModels ?? true

    // Pipeline unified override state
    const [pipelineGlobalKey, setPipelineGlobalKey] = useState('')
    const [pipelineGlobalCapOverrides, setPipelineGlobalCapOverrides] = useState<Record<string, CapabilityValue>>({})
    const pipelineGlobalOptions = getEnabledModelsByType('image')
    const pipelineGlobalCurrent = pipelineGlobalOptions.find((opt) => opt.modelKey === pipelineGlobalKey) ?? null
    const pipelineGlobalCapFields = computeCapabilityFields(pipelineGlobalCurrent, 'image')

    const handlePipelineGlobalChange = useCallback((newModelKey: string) => {
        if (!modelEditEnabled) return
        setPipelineGlobalKey(newModelKey)
        setPipelineGlobalCapOverrides({})
        if (newModelKey) {
            const pipelineFields = ['characterModel', 'locationModel', 'storyboardModel', 'editModel']
            const newModel = pipelineGlobalOptions.find((opt) => opt.modelKey === newModelKey)
            const newCapFields = extractCapabilityFieldsFromModel(
                newModel?.capabilities as Record<string, unknown> | undefined,
                'image',
            )
            allProps.batchUpdateDefaultModels(pipelineFields, newModelKey, newCapFields)
        }
    }, [modelEditEnabled, pipelineGlobalOptions, extractCapabilityFieldsFromModel, allProps])

    const handlePipelineGlobalCapChange = useCallback((field: string, rawValue: string, sample: CapabilityValue) => {
        if (!modelEditEnabled || !pipelineGlobalCurrent) return
        const parsed = allProps.parseBySample(rawValue, sample)
        setPipelineGlobalCapOverrides((prev) => ({ ...prev, [field]: parsed }))
        // Batch update all 4 pipeline fields
        const pipelineFields = ['characterModel', 'locationModel', 'storyboardModel', 'editModel']
        for (const pField of pipelineFields) {
            allProps.updateCapabilityDefault(pipelineGlobalCurrent.modelKey, field, parsed)
            // Also update each individual pipeline model's capability if they share the same model
            const resolvedField = defaultModels[pField as DefaultModelField]
            if (resolvedField === pipelineGlobalCurrent.modelKey) {
                allProps.updateCapabilityDefault(resolvedField, field, parsed)
            }
        }
    }, [modelEditEnabled, pipelineGlobalCurrent, allProps, defaultModels])

    // Resolve all models
    const textModel = resolveModel('analysisModel', 'llm', defaultModels, getEnabledModelsByType, parseModelKey, encodeModelKey)
    const videoModel = resolveModel('videoModel', 'video', defaultModels, getEnabledModelsByType, parseModelKey, encodeModelKey)
    const audioModel = resolveModel('audioModel', 'audio', defaultModels, getEnabledModelsByType, parseModelKey, encodeModelKey)

    const pipelineItems: Array<{
        field: DefaultModelField
        modelType: ModelType
        titleKey: string
        icon: AppIconName
    }> = [
            { field: 'characterModel', modelType: 'image', titleKey: 'defaultModelSection.pipelineCharacter', icon: 'user' },
            { field: 'locationModel', modelType: 'image', titleKey: 'defaultModelSection.pipelineLocation', icon: 'image' },
            { field: 'storyboardModel', modelType: 'image', titleKey: 'defaultModelSection.pipelineStoryboard', icon: 'film' },
            { field: 'editModel', modelType: 'image', titleKey: 'defaultModelSection.pipelineEdit', icon: 'edit' },
        ]

    return (
        <div className="p-8 rounded-3xl bg-[var(--glass-bg-base)] shadow-[0_8px_30px_rgb(0,0,0,0.04)] dark:shadow-[0_8px_30px_rgb(0,0,0,0.1)] relative overflow-hidden">
            {/* Background glow effects */}
            <div className="absolute -top-40 -right-40 w-96 h-96 bg-white/8 rounded-full blur-[100px] pointer-events-none" />
            <div className="absolute -bottom-40 -left-40 w-96 h-96 bg-purple-500/10 rounded-full blur-[100px] pointer-events-none" />

            <div className="relative z-10">
                {/* Header */}
                <div className="mb-8">
                    <div className="flex items-center gap-2.5 mb-1">
                        <span className="glass-surface-soft inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--glass-text-secondary)]">
                            <AppIcon name="settingsHex" className="w-4 h-4" />
                        </span>
                        <h2 className="text-xl font-bold text-[var(--glass-text-primary)]">{t('defaultModels')}</h2>
                    </div>
                    <p className="text-[13px] text-[var(--glass-text-secondary)] ml-[38px]">{t('defaultModel.hint')}</p>
                    {!modelEditEnabled ? (
                        <div
                            role="status"
                            data-testid="subaccount-readonly-models-banner"
                            className="mt-4 flex items-start gap-2 rounded-xl border border-sky-500/25 bg-sky-500/10 px-3.5 py-2.5 text-[12px] text-[var(--glass-text-secondary)]"
                        >
                            <AppIcon name="info" className="mt-0.5 h-4 w-4 shrink-0 text-sky-400" />
                            <span>
                                当前为团队子账号：工作区默认模型跟随团队主账号配置（只读），你可以在下方独立设置个人流程并发（默认 5，当前上限 {effectiveCap}）。
                            </span>
                        </div>
                    ) : null}
                </div>

                {/* ===== Section 1: Core Foundation ===== */}
                <h3 className="text-[17px] font-bold text-[var(--glass-text-primary)] mb-5 flex items-center gap-2">
                    <AppIcon name="bolt" className="w-5 h-5 text-[rgb(var(--nori-primary-text))]" />
                    {t('defaultModelSection.coreFoundation')}
                </h3>
                <div className="flex flex-col md:flex-row gap-4 mb-8">
                    {/* Text Model Card */}
                    <div className="flex-1 glass-surface p-4 rounded-2xl border border-[var(--glass-stroke-base)] hover:border-white/25 transition-colors shadow-sm bg-[var(--glass-bg-surface)]">
                        <div className="flex items-start justify-between gap-2 mb-2">
                            <div className="w-8 h-8 rounded-lg bg-white/8 flex items-center justify-center shrink-0">
                                <AppIcon name="fileText" className="w-4 h-4 text-[rgb(var(--nori-primary-text))]" />
                            </div>
                            <ConcurrencyInlineControl
                                field="analysis"
                                label={t('workflowConcurrency.analysis')}
                                value={workflowConcurrency.analysis}
                                cap={effectiveCap}
                                onChange={handleWorkflowConcurrencyChange}
                            />
                        </div>
                        <h4 className="text-[14px] font-bold text-[var(--glass-text-primary)] mb-0.5">{t('defaultModelSection.coreTextTitle')}</h4>
                        <p className="text-[11px] text-[var(--glass-text-tertiary)] mb-3">{t('defaultModelDesc.analysisModel')}</p>
                        <fieldset disabled={!modelEditEnabled} className="min-w-0 border-0 p-0 m-0 disabled:opacity-60">
                            <SmartSelector
                                field="analysisModel" modelType="llm"
                                options={textModel.options} normalizedKey={textModel.normalizedKey} current={textModel.current}
                                placeholder={t('defaultModelSection.corePlaceholder')}
                                props={allProps}
                            />
                        </fieldset>
                    </div>

                    {/* Video Model Card */}
                    <div className="flex-1 glass-surface p-4 rounded-2xl border border-[var(--glass-stroke-base)] hover:border-purple-500/30 transition-colors shadow-sm bg-[var(--glass-bg-surface)]">
                    <div className="flex items-start justify-between gap-2 mb-2">
                        <div className="w-8 h-8 rounded-lg bg-purple-500/10 flex items-center justify-center shrink-0">
                            <AppIcon name="clapperboard" className="w-4 h-4 text-purple-500" />
                        </div>
                        <ConcurrencyInlineControl
                            field="video"
                            label={t('workflowConcurrency.video')}
                            value={workflowConcurrency.video}
                            cap={effectiveCap}
                            onChange={handleWorkflowConcurrencyChange}
                        />
                    </div>
                        <h4 className="text-[14px] font-bold text-[var(--glass-text-primary)] mb-0.5">{t('defaultModelSection.coreVideoTitle')}</h4>
                        <p className="text-[11px] text-[var(--glass-text-tertiary)] mb-3">{t('defaultModelDesc.videoModel')}</p>
                        <fieldset disabled={!modelEditEnabled} className="min-w-0 border-0 p-0 m-0 disabled:opacity-60">
                            <SmartSelector
                                field="videoModel" modelType="video"
                                options={videoModel.options} normalizedKey={videoModel.normalizedKey} current={videoModel.current}
                                placeholder={t('defaultModelSection.corePlaceholder')}
                                props={allProps}
                            />
                        </fieldset>
                    </div>
                </div>


                {/* ===== Section 2: Global Image Model Config ===== */}
                <div className="mb-5 flex items-center justify-between gap-3">
                    <h3 className="text-[17px] font-bold text-[var(--glass-text-primary)] flex items-center gap-2">
                        <AppIcon name="sparklesAlt" className="w-5 h-5 text-[rgb(var(--nori-primary-text))]" />
                        {t('defaultModelSection.creativePipeline')}
                    </h3>
                    <ConcurrencyInlineControl
                        field="image"
                        label={t('workflowConcurrency.image')}
                        value={workflowConcurrency.image}
                        cap={effectiveCap}
                        onChange={handleWorkflowConcurrencyChange}
                    />
                </div>
                <fieldset disabled={!modelEditEnabled} className="min-w-0 border-0 p-0 m-0 disabled:opacity-60">
                <div className="glass-surface p-6 rounded-3xl border border-white/15 bg-white/[0.02] shadow-sm mb-8">
                    <div className="flex items-start gap-2 mb-4 px-3 py-2.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-700 dark:text-amber-400">
                        <AppIcon name="alert" className="w-4 h-4 shrink-0 mt-0.5" />
                        <span className="text-[12px] leading-relaxed">{t('imageModelTip')}</span>
                    </div>
                    {/* Batch config header */}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6 pb-6 border-b border-white/15">
                        <div>
                            <div className="text-[14px] font-semibold text-[var(--glass-text-primary)]">{t('defaultModelSection.unifiedOverride')}</div>
                            <div className="text-[12px] text-[var(--glass-text-tertiary)] mt-0.5">{t('defaultModelSection.unifiedOverrideHint')}</div>
                        </div>
                        <div className="w-full sm:w-[280px]">
                            <ModelCapabilityDropdown
                                models={pipelineGlobalOptions.map((opt) => ({
                                    value: opt.modelKey,
                                    label: opt.modelId,
                                }))}
                                value={pipelineGlobalKey || undefined}
                                onModelChange={handlePipelineGlobalChange}
                                capabilityFields={pipelineGlobalCapFields.map((d) => ({
                                    ...d,
                                    label: allProps.toCapabilityFieldLabel(d.field),
                                }))}
                                capabilityOverrides={pipelineGlobalCapOverrides}
                                onCapabilityChange={handlePipelineGlobalCapChange}
                                placeholder={t('defaultModelSection.unifiedOverridePlaceholder')}
                            />
                        </div>
                    </div>

                    {/* 4 pipeline nodes */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                        {pipelineItems.map((item) => {
                            const resolved = resolveModel(item.field, item.modelType, defaultModels, getEnabledModelsByType, parseModelKey, encodeModelKey)
                            return (
                                <div key={item.field} className="glass-surface p-4 rounded-2xl shadow-sm bg-[var(--glass-bg-surface)] flex flex-col gap-3">
                                    <div className="flex items-center gap-2 mb-1">
                                        <AppIcon name={item.icon} className="w-4 h-4 text-[var(--glass-text-tertiary)]" />
                                        <span className="text-[13px] font-semibold text-[var(--glass-text-secondary)]">{t(item.titleKey)}</span>
                                    </div>
                                    <SmartSelector
                                        field={item.field} modelType={item.modelType}
                                        options={resolved.options} normalizedKey={resolved.normalizedKey} current={resolved.current}
                                        placeholder={t('defaultModelSection.followUnified')}
                                        props={allProps}
                                    />
                                </div>
                            )
                        })}
                    </div>
                </div>
                </fieldset>

                {/* ===== Section 3: Extensions ===== */}
                <h3 className="text-[17px] font-bold text-[var(--glass-text-primary)] mb-5 flex items-center gap-2">
                    <AppIcon name="cube" className="w-5 h-5 text-emerald-500" />
                    {t('defaultModelSection.extensions')}
                </h3>
                <div className="grid grid-cols-1 gap-5">
                    {/* TTS */}
                    <div className="glass-surface p-5 rounded-2xl shadow-sm bg-[var(--glass-bg-surface)]">
                        <h4 className="text-[13px] font-semibold text-[var(--glass-text-primary)] mb-4">{t('defaultModelSection.extTTS')}</h4>
                        <fieldset disabled={!modelEditEnabled} className="min-w-0 border-0 p-0 m-0 disabled:opacity-60">
                            <SmartSelector
                                field="audioModel" modelType="audio"
                                options={audioModel.options} normalizedKey={audioModel.normalizedKey} current={audioModel.current}
                                placeholder={t('defaultModelSection.extPlaceholder')}
                                props={allProps}
                            />
                        </fieldset>
                    </div>
                </div>
            </div>
        </div>
    )
}
