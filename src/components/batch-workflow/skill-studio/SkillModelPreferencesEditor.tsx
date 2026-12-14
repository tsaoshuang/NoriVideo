'use client'

import { AppIcon } from '@/components/ui/icons'
import { CANVAS_VIDEO_DURATION_MAX } from '@/lib/canvas/generator-options'
import type {
  VideoAspectRatio,
  WorkflowSkillModelPreferences,
  WorkflowStage,
} from '@/lib/batch-workflow/types'
import type { GenerationConfigOption } from '../ModelConfigPopover'

export interface SkillModelPreferencesEditorProps {
  stage: WorkflowStage
  value: WorkflowSkillModelPreferences | null
  disabled?: boolean
  textModels?: readonly GenerationConfigOption[]
  imageModels?: readonly GenerationConfigOption[]
  videoModels?: readonly GenerationConfigOption[]
  onChange: (next: WorkflowSkillModelPreferences | null) => void
}

const ASPECT_RATIO_OPTIONS: VideoAspectRatio[] = ['9:16', '16:9', '1:1', '4:3', '3:4', '21:9']
const RESOLUTION_OPTIONS = ['480p', '720p', '1080p']

function cleanPrefs(next: WorkflowSkillModelPreferences): WorkflowSkillModelPreferences | null {
  const out: WorkflowSkillModelPreferences = {}
  if (next.llmModelKey?.trim()) out.llmModelKey = next.llmModelKey.trim()
  if (next.imageModelKey?.trim()) out.imageModelKey = next.imageModelKey.trim()
  if (next.videoModelKey?.trim()) out.videoModelKey = next.videoModelKey.trim()
  if (typeof next.temperature === 'number' && Number.isFinite(next.temperature)) {
    out.temperature = Math.round(Math.max(0, Math.min(1.2, next.temperature)) * 100) / 100
  }
  if (next.aspectRatio) out.aspectRatio = next.aspectRatio
  if (next.resolution?.trim()) out.resolution = next.resolution.trim()
  if (typeof next.durationSeconds === 'number' && Number.isFinite(next.durationSeconds) && next.durationSeconds > 0) {
    out.durationSeconds = Math.round(next.durationSeconds)
  }
  if (typeof next.generateAudio === 'boolean') out.generateAudio = next.generateAudio
  if (next.defaultStageParams && Object.keys(next.defaultStageParams).length > 0) {
    out.defaultStageParams = next.defaultStageParams
  }
  return Object.keys(out).length > 0 ? out : null
}

function modelLabel(option: GenerationConfigOption): string {
  return option.name || option.label || option.modelKey
}

export function SkillModelPreferencesEditor({
  stage,
  value,
  disabled = false,
  textModels = [],
  imageModels = [],
  videoModels = [],
  onChange,
}: SkillModelPreferencesEditorProps) {
  const prefs = value || {}
  const patch = (partial: Partial<WorkflowSkillModelPreferences>) => {
    onChange(cleanPrefs({ ...prefs, ...partial }))
  }

  const isVideoStage = stage === 'video_gen'
  const isAssetStage = stage === 'asset_extraction'
  const isTextDriven = !isVideoStage

  return (
    <div className="wf-studio-prefs">
      {isVideoStage ? (
        <div className="wf-studio-notice is-info">
          <AppIcon name="infoCircle" className="h-4 w-4 shrink-0" />
          <div>
            <strong>第 5 步（生成视频）由模型偏好直接驱动</strong>
            <p>
              本环节不会将 System Prompt 发送给大语言模型，而是读取下方的首选视频模型、画幅比例、分辨率、时长和伴音偏好（优先级：单镜微调 &gt; 工作流模型配置 &gt; Skill 模型偏好）。
            </p>
          </div>
        </div>
      ) : (
        <div className="wf-studio-notice">
          <AppIcon name="cpu" className="h-4 w-4 shrink-0" />
          <div>
            <strong>模型与采样偏好（可选）</strong>
            <p>
              留空表示自动跟随用户工作流的模型配置；为特定 Skill 指定首选模型或采样温度，可稳定复现该配方的风格与输出结构。
            </p>
          </div>
        </div>
      )}

      {isTextDriven ? (
        <div className="wf-field-row">
          <label className="wf-field">
            <span className="wf-label">首选文本推理模型（LLM）</span>
            {textModels.length > 0 ? (
              <select
                className="wf-select wf-select-sm"
                disabled={disabled}
                value={prefs.llmModelKey || ''}
                onChange={(e) => patch({ llmModelKey: e.target.value || undefined })}
              >
                <option value="">跟随工作流配置</option>
                {prefs.llmModelKey && !textModels.some((m) => m.modelKey === prefs.llmModelKey) ? (
                  <option value={prefs.llmModelKey}>{prefs.llmModelKey}（已配置）</option>
                ) : null}
                {textModels.map((m) => (
                  <option key={m.modelKey} value={m.modelKey}>
                    {modelLabel(m)}{m.available === false ? '（未就绪）' : ''}
                  </option>
                ))}
              </select>
            ) : (
              <input
                className="wf-input wf-input-sm wf-mono"
                disabled={disabled}
                value={prefs.llmModelKey || ''}
                placeholder="留空则跟随工作流配置（如 nori::nori-gpt）"
                onChange={(e) => patch({ llmModelKey: e.target.value || undefined })}
              />
            )}
          </label>

          <div className="wf-field">
            <div className="flex items-center justify-between gap-2">
              <span className="wf-label" style={{ marginBottom: 0 }}>采样温度（Temperature）</span>
              <div className="flex items-center gap-2">
                <span className="wf-badge is-muted wf-num">
                  {typeof prefs.temperature === 'number' ? prefs.temperature.toFixed(2) : '默认'}
                </span>
                {typeof prefs.temperature === 'number' && !disabled ? (
                  <button
                    type="button"
                    className="wf-btn wf-btn-ghost wf-btn-xs"
                    onClick={() => patch({ temperature: undefined })}
                  >
                    重置
                  </button>
                ) : null}
              </div>
            </div>
            <div className="wf-studio-slider-row">
              <span className="wf-field-hint">严谨 0.0</span>
              <input
                type="range"
                min={0}
                max={1.2}
                step={0.05}
                disabled={disabled}
                aria-label="采样温度"
                value={typeof prefs.temperature === 'number' ? prefs.temperature : 0.55}
                onChange={(e) => patch({ temperature: Number(e.target.value) })}
              />
              <span className="wf-field-hint">发散 1.2</span>
            </div>
          </div>
        </div>
      ) : null}

      {isAssetStage ? (
        <label className="wf-field">
          <span className="wf-label">首选资产出图模型（Image Model）</span>
          {imageModels.length > 0 ? (
            <select
              className="wf-select wf-select-sm"
              disabled={disabled}
              value={prefs.imageModelKey || ''}
              onChange={(e) => patch({ imageModelKey: e.target.value || undefined })}
            >
              <option value="">跟随工作流配置</option>
              {prefs.imageModelKey && !imageModels.some((m) => m.modelKey === prefs.imageModelKey) ? (
                <option value={prefs.imageModelKey}>{prefs.imageModelKey}（已配置）</option>
              ) : null}
              {imageModels.map((m) => (
                <option key={m.modelKey} value={m.modelKey}>
                  {modelLabel(m)}{m.available === false ? '（未就绪）' : ''}
                </option>
              ))}
            </select>
          ) : (
            <input
              className="wf-input wf-input-sm wf-mono"
              disabled={disabled}
              value={prefs.imageModelKey || ''}
              placeholder="留空则跟随工作流配置"
              onChange={(e) => patch({ imageModelKey: e.target.value || undefined })}
            />
          )}
        </label>
      ) : null}

      {isVideoStage ? (
        <>
          <div className="wf-field-row">
            <label className="wf-field">
              <span className="wf-label">首选视频生成模型</span>
              {videoModels.length > 0 ? (
                <select
                  className="wf-select wf-select-sm"
                  disabled={disabled}
                  value={prefs.videoModelKey || ''}
                  onChange={(e) => patch({ videoModelKey: e.target.value || undefined })}
                >
                  <option value="">跟随工作流配置</option>
                  {prefs.videoModelKey && !videoModels.some((m) => m.modelKey === prefs.videoModelKey) ? (
                    <option value={prefs.videoModelKey}>{prefs.videoModelKey}（已配置）</option>
                  ) : null}
                  {videoModels.map((m) => (
                    <option key={m.modelKey} value={m.modelKey}>
                      {modelLabel(m)}{m.available === false ? '（未就绪）' : ''}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  className="wf-input wf-input-sm wf-mono"
                  disabled={disabled}
                  value={prefs.videoModelKey || ''}
                  placeholder="留空则跟随工作流配置"
                  onChange={(e) => patch({ videoModelKey: e.target.value || undefined })}
                />
              )}
            </label>

            <label className="wf-field">
              <span className="wf-label">默认单镜时长（秒）</span>
              <input
                type="number"
                min={2}
                max={CANVAS_VIDEO_DURATION_MAX}
                className="wf-input wf-input-sm wf-num"
                disabled={disabled}
                value={prefs.durationSeconds ?? ''}
                placeholder="跟随分镜 / 模型默认"
                onChange={(e) => {
                  const val = e.target.value.trim()
                  patch({ durationSeconds: val ? Number(val) : undefined })
                }}
              />
            </label>
          </div>

          <div className="wf-field-row">
            <div className="wf-field">
              <span className="wf-label">推荐画幅比例</span>
              <div className="wf-param-pills">
                <button
                  type="button"
                  disabled={disabled}
                  className={`wf-param-pill${!prefs.aspectRatio ? ' is-active' : ''}`}
                  onClick={() => patch({ aspectRatio: undefined })}
                >
                  跟随配置
                </button>
                {ASPECT_RATIO_OPTIONS.map((ratio) => (
                  <button
                    key={ratio}
                    type="button"
                    disabled={disabled}
                    className={`wf-param-pill wf-num${prefs.aspectRatio === ratio ? ' is-active' : ''}`}
                    onClick={() => patch({ aspectRatio: ratio })}
                  >
                    {ratio}
                  </button>
                ))}
              </div>
            </div>

            <div className="wf-field">
              <span className="wf-label">推荐分辨率与伴音</span>
              <div className="flex items-center gap-3 flex-wrap">
                <div className="wf-param-pills">
                  <button
                    type="button"
                    disabled={disabled}
                    className={`wf-param-pill${!prefs.resolution ? ' is-active' : ''}`}
                    onClick={() => patch({ resolution: undefined })}
                  >
                    默认
                  </button>
                  {RESOLUTION_OPTIONS.map((res) => (
                    <button
                      key={res}
                      type="button"
                      disabled={disabled}
                      className={`wf-param-pill wf-num${prefs.resolution === res ? ' is-active' : ''}`}
                      onClick={() => patch({ resolution: res })}
                    >
                      {res}
                    </button>
                  ))}
                </div>
                <label className="inline-flex items-center gap-2 text-[12px] text-[var(--fos-text-2)] cursor-pointer">
                  <input
                    type="checkbox"
                    role="switch"
                    className="wf-switch"
                    disabled={disabled}
                    checked={prefs.generateAudio !== false}
                    onChange={(e) => patch({ generateAudio: e.target.checked })}
                  />
                  <span>生成原声伴音</span>
                </label>
              </div>
            </div>
          </div>
        </>
      ) : null}
    </div>
  )
}
