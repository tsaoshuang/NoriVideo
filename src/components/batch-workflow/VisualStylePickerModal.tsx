'use client'

import { useEffect, useMemo, useState } from 'react'
import { ViewportDialogLayer } from '@/components/frameos/ViewportDialogLayer'
import { AppIcon } from '@/components/ui/icons'
import {
  CUSTOM_VISUAL_STYLE_ID,
  WORKFLOW_VISUAL_STYLE_CATEGORIES,
  WORKFLOW_VISUAL_STYLE_PRESETS,
  resolveEffectiveWorkflowVisualStyle,
  type WorkflowVisualStyleCategory,
  type WorkflowVisualStylePreset,
} from '@/lib/batch-workflow/visual-styles'

export interface VisualStyleSelection {
  visualStyleId: string | null
  visualStyleName: string | null
  visualStylePrompt: string | null
}

export interface VisualStylePickerModalProps {
  open: boolean
  selectedStyleId?: string | null
  selectedStyleName?: string | null
  selectedStylePrompt?: string | null
  saving?: boolean
  onSelect: (selection: VisualStyleSelection) => void | Promise<void>
  onClose: () => void
}

export function VisualStylePickerModal({
  open,
  selectedStyleId = null,
  selectedStyleName = null,
  selectedStylePrompt = null,
  saving = false,
  onSelect,
  onClose,
}: VisualStylePickerModalProps) {
  const [category, setCategory] = useState<'all' | WorkflowVisualStyleCategory>('all')
  const [customOpen, setCustomOpen] = useState(false)
  const [customName, setCustomName] = useState('')
  const [customPrompt, setCustomPrompt] = useState('')

  const currentEffective = useMemo(
    () => resolveEffectiveWorkflowVisualStyle({
      visualStyleId: selectedStyleId,
      visualStyleName: selectedStyleName,
      visualStylePrompt: selectedStylePrompt,
    }),
    [selectedStyleId, selectedStyleName, selectedStylePrompt],
  )

  useEffect(() => {
    if (!open) return
    setCategory('all')
    if (currentEffective.isCustom && currentEffective.prompt) {
      setCustomOpen(true)
      setCustomName(currentEffective.name || '')
      setCustomPrompt(currentEffective.prompt)
    } else {
      setCustomOpen(false)
      setCustomName('')
      setCustomPrompt('')
    }
  }, [open, currentEffective.isCustom, currentEffective.name, currentEffective.prompt])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !saving) {
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose, saving])

  const filteredPresets = useMemo(() => {
    if (category === 'all') return WORKFLOW_VISUAL_STYLE_PRESETS
    return WORKFLOW_VISUAL_STYLE_PRESETS.filter((preset) => preset.category === category)
  }, [category])

  if (!open) return null

  const handlePickPreset = (preset: WorkflowVisualStylePreset) => {
    if (saving) return
    void onSelect({
      visualStyleId: preset.id,
      visualStyleName: preset.name,
      visualStylePrompt: preset.prompt,
    })
    onClose()
  }

  const handleClearStyle = () => {
    if (saving) return
    void onSelect({
      visualStyleId: null,
      visualStyleName: null,
      visualStylePrompt: null,
    })
    onClose()
  }

  const handleApplyCustom = () => {
    if (saving) return
    const prompt = customPrompt.trim()
    if (!prompt) return
    void onSelect({
      visualStyleId: CUSTOM_VISUAL_STYLE_ID,
      visualStyleName: customName.trim() || '自定义画面风格',
      visualStylePrompt: prompt,
    })
    onClose()
  }

  return (
    <ViewportDialogLayer>
      <div
        className="wf-modal-backdrop wf-style-picker-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label="选择画面风格"
        data-testid="wf-visual-style-modal"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget && !saving) onClose()
        }}
      >
        <div className="wf-style-picker-dialog">
          <div className="wf-style-picker-head">
            <div className="wf-style-picker-head-copy">
              <h3>选择画面风格</h3>
              <p>选定一种画风后，系统会自动将画风提示词同步到剧本改写、资产出图与分镜生视频</p>
            </div>
            <button
              type="button"
              className="wf-btn wf-btn-ghost wf-btn-icon wf-btn-sm"
              aria-label="关闭画面风格选择"
              disabled={saving}
              onClick={onClose}
            >
              <AppIcon name="close" className="h-4 w-4" />
            </button>
          </div>

          <div className="wf-style-picker-toolbar">
            <div className="wf-style-picker-tabs" role="tablist" aria-label="画风分类">
              {WORKFLOW_VISUAL_STYLE_CATEGORIES.map((tab) => {
                const active = category === tab.id
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className={`wf-style-picker-tab${active ? ' is-active' : ''}`}
                    onClick={() => setCategory(tab.id)}
                  >
                    {tab.label}
                  </button>
                )
              })}
            </div>
            <div className="wf-style-picker-toolbar-actions">
              <button
                type="button"
                className={`wf-btn wf-btn-ghost wf-btn-xs${!currentEffective.id ? ' is-pressed' : ''}`}
                data-testid="wf-style-clear"
                disabled={saving}
                onClick={handleClearStyle}
              >
                跟随原片（不锁定）
              </button>
              <button
                type="button"
                className={`wf-btn wf-btn-subtle wf-btn-xs${customOpen ? ' is-pressed' : ''}`}
                data-testid="wf-style-custom-toggle"
                disabled={saving}
                onClick={() => setCustomOpen((prev) => !prev)}
              >
                <AppIcon name="sparkles" className="h-3.5 w-3.5" />
                <span>自定义画风</span>
              </button>
            </div>
          </div>

          <div className="wf-style-picker-body">
            {customOpen ? (
              <div className="wf-style-custom-box" data-testid="wf-style-custom-box">
                <div className="wf-style-section-title">
                  <span className="wf-style-section-accent" aria-hidden="true" />
                  <span>自定义画面风格</span>
                </div>
                <div className="wf-style-custom-grid">
                  <label className="wf-style-custom-field">
                    <span>风格名称（可选）</span>
                    <input
                      type="text"
                      className="wf-input"
                      maxLength={40}
                      placeholder="例如：赛博朋克霓虹雨夜"
                      value={customName}
                      onChange={(event) => setCustomName(event.target.value)}
                    />
                  </label>
                  <label className="wf-style-custom-field is-full">
                    <span>画面风格描述词 *</span>
                    <textarea
                      className="wf-textarea"
                      rows={3}
                      maxLength={800}
                      placeholder="描述画风、年代、色调、光影、材质或对白口音，例如：90年代港风胶片质感，潮湿雨夜霓虹反射，高反差电影布光…"
                      value={customPrompt}
                      onChange={(event) => setCustomPrompt(event.target.value)}
                    />
                  </label>
                </div>
                <div className="wf-style-custom-actions">
                  <button
                    type="button"
                    className="wf-btn wf-btn-primary wf-btn-sm"
                    data-testid="wf-style-custom-apply"
                    disabled={saving || !customPrompt.trim()}
                    onClick={handleApplyCustom}
                  >
                    使用此自定义风格
                  </button>
                </div>
              </div>
            ) : null}

            <div className="wf-style-section-title">
              <span className="wf-style-section-accent" aria-hidden="true" />
              <span>预设风格</span>
              <span className="wf-style-section-count">{filteredPresets.length} 套</span>
            </div>

            <div className="wf-style-grid">
              {filteredPresets.map((preset) => {
                const isSelected = currentEffective.id === preset.id
                return (
                  <button
                    key={preset.id}
                    type="button"
                    className={`wf-style-card${isSelected ? ' is-selected' : ''}`}
                    data-testid={`wf-style-card-${preset.id}`}
                    aria-pressed={isSelected}
                    disabled={saving}
                    title={preset.prompt}
                    onClick={() => handlePickPreset(preset)}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={preset.thumbnailUrl}
                      alt={preset.name}
                      className="wf-style-card-img"
                      loading="lazy"
                    />
                    <span className="wf-style-card-scrim" aria-hidden="true" />
                    {isSelected ? (
                      <span className="wf-style-card-check" aria-label="当前已选">
                        <AppIcon name="check" className="h-3.5 w-3.5" />
                      </span>
                    ) : null}
                    <span className="wf-style-card-copy">
                      <strong>{preset.name}</strong>
                      <small>{preset.description}</small>
                    </span>
                  </button>
                )
              })}
            </div>
          </div>

          {currentEffective.prompt ? (
            <div className="wf-style-picker-foot">
              <span className="wf-style-picker-foot-label">
                当前生效：{currentEffective.name}
              </span>
              <span className="wf-style-picker-foot-prompt" title={currentEffective.prompt}>
                {currentEffective.prompt}
              </span>
            </div>
          ) : null}
        </div>
      </div>
    </ViewportDialogLayer>
  )
}
