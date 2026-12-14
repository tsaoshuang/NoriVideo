'use client'

import { AppIcon } from '@/components/ui/icons'
import type { VideoInputMode, WorkflowModelConfig } from '@/lib/batch-workflow/types'
import type { ResolvedVideoCapabilities } from '../workflow-client-utils'
import {
  VIDEO_INPUT_MODE_OPTIONS,
  buildSwitchedVideoModelPatch,
  formatVideoInputModeLabel,
  isVideoModelOptionAvailable,
  isVideoModelOptionConfigured,
  resolveVideoDisplayName,
  type NamedVideoModelLike,
} from './video-model-helpers'

export interface Stage5ToolbarModelSwitcherProps {
  modelConfig: WorkflowModelConfig
  videoModels: readonly NamedVideoModelLike[]
  modelDisplayNames?: Readonly<Record<string, string>> | null
  saving?: boolean
  disabled?: boolean
  onUpdateModelConfig: (patch: Partial<WorkflowModelConfig>) => Promise<void> | void
  onError?: (message: string) => void
}

export function Stage5ToolbarModelSwitcher({
  modelConfig,
  videoModels,
  modelDisplayNames,
  saving = false,
  disabled = false,
  onUpdateModelConfig,
  onError,
}: Stage5ToolbarModelSwitcherProps) {
  const currentKey = modelConfig.videoModelKey
  const hasCurrentInList = videoModels.some((m) => m.modelKey === currentKey || m.value === currentKey)
  const liveModelName = resolveVideoDisplayName(currentKey, videoModels, modelDisplayNames)

  const handleModelChange = async (nextKey: string) => {
    const patch = buildSwitchedVideoModelPatch(nextKey, modelConfig, videoModels)
    if (!patch) return
    try {
      await onUpdateModelConfig(patch)
    } catch (err) {
      onError?.(err instanceof Error ? err.message : '切换视频模型失败')
    }
  }

  return (
    <div
      className="inline-flex flex-wrap items-center gap-1.5"
      data-testid="wf-s5-model-switcher"
    >
      <label className="sr-only" htmlFor="wf-s5-video-model-select">
        切换 Stage 5 工作流视频模型
      </label>
      <select
        id="wf-s5-video-model-select"
        data-testid="wf-s5-video-model-select"
        aria-label="工作流视频模型"
        className="wf-select wf-select-sm"
        style={{ width: 'auto', minWidth: 140, maxWidth: 220 }}
        disabled={saving || disabled}
        title={`当前视频模型：${liveModelName} · ${modelConfig.videoAspectRatio} · ${modelConfig.videoResolution} · ${modelConfig.videoDurationSeconds}s · ${modelConfig.videoGenerateAudio ? '含音效' : '静音'} · ${formatVideoInputModeLabel(modelConfig.videoInputMode)}`}
        value={currentKey}
        onChange={(event) => {
          void handleModelChange(event.target.value)
        }}
      >
        {!hasCurrentInList && currentKey ? (
          <option value={currentKey} disabled>
            {liveModelName}（当前）
          </option>
        ) : null}
        {videoModels.map((model) => {
          const key = (model.modelKey || model.value || '').trim()
          if (!key) return null
          const available = isVideoModelOptionAvailable(model)
          const configured = isVideoModelOptionConfigured(model)
          const displayName = (model.label || model.name || resolveVideoDisplayName(key, [model], modelDisplayNames)).trim()
          const suffix = !available ? (configured ? '（不可用）' : '（未配置）') : ''
          return (
            <option key={key} value={key} disabled={!available}>
              {displayName}{suffix}
            </option>
          )
        })}
      </select>
      {saving ? <span className="wf-spinner" aria-label="保存模型配置中" /> : null}
    </div>
  )
}

export interface Stage5StaleModelBannerProps {
  liveModelName: string
  staleShotIds: readonly string[]
  isMixed: boolean
  running?: boolean
  onRerollAll: () => void
  onRerollStaleShots: (shotIds: string[]) => void
}

export function Stage5StaleModelBanner({
  liveModelName,
  staleShotIds,
  isMixed,
  running = false,
  onRerollAll,
  onRerollStaleShots,
}: Stage5StaleModelBannerProps) {
  if (staleShotIds.length === 0) return null

  return (
    <div className="wf-stale-banner" role="status" data-testid="wf-s5-stale-model-banner">
      <div className="wf-stale-banner-main">
        <AppIcon name="alert" className="wf-stale-banner-icon h-4 w-4" />
        <span>
          当前已切换至 <strong>{liveModelName}</strong>，已有{' '}
          {isMixed ? ` ${staleShotIds.length} 个镜头仍为旧模型成片` : '镜头含旧模型成片'}，可单独重抽或全部重抽
        </span>
      </div>
      <div className="wf-stale-banner-actions">
        {isMixed ? (
          <button
            type="button"
            className="wf-btn wf-btn-warning wf-btn-xs"
            data-testid="wf-s5-reroll-stale-only"
            disabled={running}
            onClick={() => onRerollStaleShots([...staleShotIds])}
          >
            <AppIcon name="refresh" className="h-3 w-3" />
            <span>仅重抽旧模型镜头</span>
          </button>
        ) : null}
        <button
          type="button"
          className="wf-btn wf-btn-xs"
          data-testid="wf-s5-reroll-all-live-model"
          disabled={running}
          onClick={onRerollAll}
        >
          <AppIcon name="sparkles" className="h-3 w-3" />
          <span>全部用当前模型重抽</span>
        </button>
      </div>
    </div>
  )
}

export interface Stage5ShotModelRerollFieldsProps {
  shotId: string
  liveModelName: string
  videoModels?: readonly NamedVideoModelLike[]
  modelDisplayNames?: Readonly<Record<string, string>> | null
  selectedVideoModelKey: string
  onChangeVideoModelKey: (nextKey: string) => void
  inputMode: VideoInputMode
  onChangeInputMode: (nextMode: VideoInputMode) => void
  durationSec: number
  durationOptionsList: readonly number[]
  onChangeDurationSec: (nextSec: number) => void
  generateAudio: boolean
  onChangeGenerateAudio: (next: boolean) => void
  supportsAudio: boolean
  capabilities: ResolvedVideoCapabilities
  disabled?: boolean
}

export function Stage5ShotModelRerollFields({
  shotId,
  liveModelName,
  videoModels,
  modelDisplayNames,
  selectedVideoModelKey,
  onChangeVideoModelKey,
  inputMode,
  onChangeInputMode,
  durationSec,
  durationOptionsList,
  onChangeDurationSec,
  generateAudio,
  onChangeGenerateAudio,
  supportsAudio,
  capabilities,
  disabled = false,
}: Stage5ShotModelRerollFieldsProps) {
  const hasModels = Boolean(videoModels && videoModels.length > 0)

  return (
    <div className="wf-s5-reroll-grid" data-testid="wf-s5-shot-reroll-controls">
      {hasModels ? (
        <div className="wf-s5-reroll-row">
          <span className="wf-param-label wf-s5-reroll-label">视频模型</span>
          <div className="wf-s5-reroll-control">
            <select
              aria-label={`镜头 ${shotId} 视频模型`}
              data-testid="wf-s5-shot-model-select"
              className="wf-select wf-select-sm"
              style={{ width: 'auto', minWidth: 160, maxWidth: 'min(320px, 100%)' }}
              disabled={disabled}
              value={selectedVideoModelKey}
              onChange={(event) => onChangeVideoModelKey(event.target.value)}
            >
              <option value="">跟随工作流当前模型 ({liveModelName})</option>
              {selectedVideoModelKey && !videoModels!.some((m) => (m.modelKey || m.value || '').trim() === selectedVideoModelKey) ? (
                <option value={selectedVideoModelKey} disabled>
                  {resolveVideoDisplayName(selectedVideoModelKey, videoModels, modelDisplayNames)}
                </option>
              ) : null}
              {videoModels!.map((model) => {
                const key = (model.modelKey || model.value || '').trim()
                if (!key) return null
                const available = isVideoModelOptionAvailable(model)
                const configured = isVideoModelOptionConfigured(model)
                const displayName = (model.label || model.name || resolveVideoDisplayName(key, [model], modelDisplayNames)).trim()
                const suffix = !available ? (configured ? '（不可用）' : '（未配置）') : ''
                return (
                  <option key={key} value={key} disabled={!available}>
                    {displayName}{suffix}
                  </option>
                )
              })}
            </select>
          </div>
        </div>
      ) : null}

      <div className="wf-s5-reroll-row">
        <span className="wf-param-label wf-s5-reroll-label">输入模式</span>
        <div className="wf-s5-reroll-control">
          <div className="wf-param-pills" data-testid="wf-s5-shot-input-mode-pills">
            {VIDEO_INPUT_MODE_OPTIONS.map((opt) => {
              const modeDisabled = disabled
                || (opt.value === 'image' && !capabilities.supportsFirstFrame)
                || (opt.value === 'firstlastframe' && (!capabilities.supportsFirstLastFrame || !capabilities.supportsFirstFrame))
              const isActive = inputMode === opt.value && !modeDisabled
              return (
                <button
                  key={opt.value}
                  type="button"
                  disabled={modeDisabled}
                  aria-pressed={isActive}
                  title={
                    opt.value === 'image' && !capabilities.supportsFirstFrame
                      ? '当前所选模型不支持图生视频模式'
                      : opt.value === 'firstlastframe' && (!capabilities.supportsFirstLastFrame || !capabilities.supportsFirstFrame)
                        ? '当前所选模型不支持首尾帧模式'
                        : opt.hint
                  }
                  className={`wf-param-pill${isActive ? ' is-active' : ''}`}
                  style={modeDisabled ? { opacity: 0.42, cursor: 'not-allowed' } : undefined}
                  onClick={() => {
                    if (!modeDisabled) onChangeInputMode(opt.value)
                  }}
                >
                  {opt.label}
                </button>
              )
            })}
          </div>
        </div>
      </div>

      <div className="wf-s5-reroll-row">
        <span className="wf-param-label wf-s5-reroll-label">时长</span>
        <div className="wf-s5-reroll-control">
          <select
            aria-label={`镜头 ${shotId} 微调时长`}
            data-testid="wf-s5-shot-duration-select"
            className="wf-select wf-select-sm wf-num"
            style={{ width: 'auto', minWidth: 74 }}
            disabled={disabled}
            value={durationSec}
            onChange={(event) => onChangeDurationSec(Number(event.target.value) || durationOptionsList[0] || 5)}
          >
            {durationOptionsList.map((sec) => (
              <option key={sec} value={sec}>{sec}s</option>
            ))}
          </select>
        </div>
      </div>

      <div className="wf-s5-reroll-row">
        <span className="wf-param-label wf-s5-reroll-label">生成声音</span>
        <div className="wf-s5-reroll-control">
          <label className="inline-flex items-center gap-2 text-[11px] text-[var(--fos-text-2)]">
            <input
              type="checkbox"
              role="switch"
              className="wf-switch"
              data-testid="wf-s5-shot-audio-toggle"
              aria-label={`镜头 ${shotId} 生成声音`}
              checked={supportsAudio ? generateAudio : false}
              disabled={disabled || !supportsAudio}
              onChange={(event) => onChangeGenerateAudio(event.target.checked)}
            />
            <span>{supportsAudio ? (generateAudio ? '开启' : '静音') : '当前模型不支持声音'}</span>
          </label>
        </div>
      </div>
    </div>
  )
}
