'use client'

import { useCallback } from 'react'
import { useTranslations } from 'next-intl'
import { resolveTaskPresentationState } from '@/lib/task/presentation'
import type { CapabilityValue } from '@/lib/model-config-contract'
import {
  encodeModelKey,
  parseModelKey,
  useProviders,
} from '../api-config'
import { ApiConfigToolbar } from './ApiConfigToolbar'
import { DefaultModelCards } from './DefaultModelCards'
import { StorageConfigCard } from './StorageConfigCard'
import { useApiConfigFilters } from './hooks/useApiConfigFilters'

const showInternalStorageConfig = process.env.NEXT_PUBLIC_NORI_INTERNAL_AGENT_TOOLS === 'true'

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function isCapabilityValue(value: unknown): value is CapabilityValue {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
}

function extractCapabilityFieldsFromModel(
  capabilities: Record<string, unknown> | undefined,
  modelType: string,
): Array<{ field: string; options: CapabilityValue[] }> {
  if (!capabilities) return []
  const namespace = capabilities[modelType]
  if (!isRecord(namespace)) return []
  return Object.entries(namespace)
    .filter(([key, value]) => key.endsWith('Options') && Array.isArray(value) && value.every(isCapabilityValue) && value.length > 0)
    .map(([key, value]) => ({
      field: key.slice(0, -'Options'.length),
      options: value as CapabilityValue[],
    }))
}

function parseBySample(input: string, sample: CapabilityValue): CapabilityValue {
  if (typeof sample === 'number') return Number(input)
  if (typeof sample === 'boolean') return input === 'true'
  return input
}

function toCapabilityFieldLabel(field: string): string {
  return field.replace(/([A-Z])/g, ' $1').replace(/^./, (char) => char.toUpperCase())
}

export function ApiConfigTabContainer() {
  const {
    providers,
    models,
    defaultModels,
    workflowConcurrency,
    workflowConcurrencyCap,
    canEditWorkspaceModels,
    saveError,
    capabilityDefaults,
    loading,
    saveStatus,
    updateDefaultModel,
    batchUpdateDefaultModels,
    updateWorkflowConcurrency,
    updateCapabilityDefault,
  } = useProviders()

  const t = useTranslations('apiConfig')
  const tc = useTranslations('common')
  const savingState =
    saveStatus === 'saving'
      ? resolveTaskPresentationState({
        phase: 'processing',
        intent: 'modify',
        resource: 'text',
        hasOutput: true,
      })
      : null

  const {
    getEnabledModelsByType,
  } = useApiConfigFilters({
    providers,
    models,
  })

  const handleWorkflowConcurrencyChange = useCallback(
    (field: 'analysis' | 'image' | 'video', rawValue: string) => {
      const parsed = Number.parseInt(rawValue, 10)
      if (!Number.isFinite(parsed) || parsed <= 0) return
      updateWorkflowConcurrency(field, Math.min(parsed, workflowConcurrencyCap))
    },
    [updateWorkflowConcurrency, workflowConcurrencyCap],
  )

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-[var(--glass-text-tertiary)]">
        {tc('loading')}
      </div>
    )
  }



  return (
    <div className="flex h-full flex-col">
      <ApiConfigToolbar
        title={t('title')}
        saveStatus={saveStatus}
        savingState={savingState}
        savingLabel={t('saving')}
        savedLabel={t('saved')}
        saveFailedLabel={t('saveFailed')}
      />

      <div className="flex-1 overflow-y-auto">
        <div className="space-y-6 p-6">
          {saveStatus === 'error' && saveError ? (
            <div role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-[12px] text-red-400">
              {saveError}
            </div>
          ) : null}
          {showInternalStorageConfig ? <StorageConfigCard /> : null}
          <DefaultModelCards
            t={t}
            defaultModels={defaultModels}
            getEnabledModelsByType={getEnabledModelsByType}
            parseModelKey={parseModelKey}
            encodeModelKey={encodeModelKey}
            updateDefaultModel={updateDefaultModel}
            batchUpdateDefaultModels={batchUpdateDefaultModels}
            extractCapabilityFieldsFromModel={extractCapabilityFieldsFromModel}
            toCapabilityFieldLabel={toCapabilityFieldLabel}
            capabilityDefaults={capabilityDefaults}
            updateCapabilityDefault={updateCapabilityDefault}
            parseBySample={parseBySample}
            workflowConcurrency={workflowConcurrency}
            workflowConcurrencyCap={workflowConcurrencyCap}
            canEditWorkspaceModels={canEditWorkspaceModels}
            handleWorkflowConcurrencyChange={handleWorkflowConcurrencyChange}
          />

          <div className="rounded-xl border border-[var(--glass-border)] bg-[var(--glass-surface)] p-4 text-[13px] text-[var(--glass-text-secondary)]">
            {canEditWorkspaceModels
              ? '平台 API 与模型由管理员统一配置。你可以在这里调整默认创作模型、生成参数和并发，无需重复填写平台密钥。'
              : `工作区默认模型跟随团队主账号配置（只读）；你可以独立调整当前账号的 1–${workflowConcurrencyCap} 路流程并发上限（默认 5）。`}
          </div>
        </div>
      </div>
    </div>
  )
}
