'use client'

import { useRef, useState } from 'react'
import type { DragEvent } from 'react'
import { AppIcon } from '@/components/ui/icons'
import {
  formatUploadBytes,
  formatUploadEta,
  formatUploadSpeed,
  type VideoMultipartUploadProgress,
} from '@/lib/frameos/multipart-upload-client'
import { SOURCE_COPY } from './stage-copy'
import { readScriptFileInBrowser, SCRIPT_FILE_ACCEPT } from '@/lib/batch-workflow/read-script-file-client'

export type WorkflowSourceMode = 'video' | 'script'

export interface WorkflowSourceVideo {
  title: string
  durationSec?: number | null
  thumbnailUrl?: string | null
}

export interface WorkflowSourceInputProps {
  mode: WorkflowSourceMode
  video: WorkflowSourceVideo | null
  script: string
  uploading?: boolean
  uploadProgress?: VideoMultipartUploadProgress | null
  uploadingFileName?: string | null
  error?: string | null
  size?: 'regular' | 'hero'
  disabled?: boolean
  onModeChange: (mode: WorkflowSourceMode) => void
  onPickFile: (file: File) => void
  /** @deprecated Asset library picker removed from source input; kept optional for prop compatibility. */
  onOpenLibrary?: () => void
  onClearVideo: () => void
  onCancelUpload?: () => void
  onScriptChange: (text: string) => void
  /** Optional: when importing a script directly, allow skipping S2 script rewrite and jumping to S3. */
  skipScriptRewrite?: boolean
  onSkipScriptRewriteChange?: (skip: boolean) => void
}

export type WorkflowSourceState = 'empty' | 'dragover' | 'uploading' | 'ready' | 'script' | 'error'

export function resolveWorkflowSourceState(props: {
  mode: WorkflowSourceMode
  video: WorkflowSourceVideo | null
  uploading?: boolean
  error?: string | null
  dragOver?: boolean
}): WorkflowSourceState {
  if (props.uploading) return 'uploading'
  if (props.mode === 'script') return 'script'
  if (props.video) return 'ready'
  if (props.error) return 'error'
  if (props.dragOver) return 'dragover'
  return 'empty'
}

function formatDuration(seconds?: number | null): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return ''
  const total = Math.round(seconds)
  const mins = Math.floor(total / 60)
  const secs = total % 60
  return `${mins}:${String(secs).padStart(2, '0')}`
}

export function WorkflowSourceInput({
  mode,
  video,
  script,
  uploading = false,
  uploadProgress = null,
  uploadingFileName = null,
  error = null,
  size = 'regular',
  disabled = false,
  onModeChange,
  onPickFile,
  onClearVideo,
  onCancelUpload,
  onScriptChange,
  skipScriptRewrite = false,
  onSkipScriptRewriteChange,
}: WorkflowSourceInputProps) {
  const [dragOver, setDragOver] = useState(false)
  const [scriptFileError, setScriptFileError] = useState<string | null>(null)
  const [extractingScriptFile, setExtractingScriptFile] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const scriptFileInputRef = useRef<HTMLInputElement>(null)
  const state = resolveWorkflowSourceState({ mode, video, uploading, error, dragOver })
  const locked = disabled || uploading

  const openPicker = () => {
    if (!locked) fileInputRef.current?.click()
  }

  const openScriptFilePicker = () => {
    if (!disabled && !extractingScriptFile) scriptFileInputRef.current?.click()
  }

  const handleImportScriptFile = async (file: File) => {
    setExtractingScriptFile(true)
    try {
      const content = await readScriptFileInBrowser(file)
      setScriptFileError(null)
      onScriptChange(content)
    } catch (err) {
      setScriptFileError(err instanceof Error ? err.message : SOURCE_COPY.scriptImportError)
    } finally {
      setExtractingScriptFile(false)
    }
  }

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setDragOver(false)
    if (locked) return
    const file = event.dataTransfer.files?.[0]
    if (file) onPickFile(file)
  }

  return (
    <div
      className={`wf-source is-${size}`}
      data-testid="wf-source-input"
      data-mode={mode}
      data-state={state}
      role="group"
      aria-label="参考视频或剧本"
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="video/*"
        hidden
        data-testid="wf-source-file"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (file) onPickFile(file)
        }}
      />
      <input
        ref={scriptFileInputRef}
        type="file"
        accept={SCRIPT_FILE_ACCEPT}
        hidden
        data-testid="wf-source-script-file"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (file) void handleImportScriptFile(file)
        }}
      />

      {state === 'script' ? (
        <>
          <div
            className="wf-source-script"
            onDragOver={(event) => { event.preventDefault() }}
            onDrop={(event) => {
              event.preventDefault()
              if (disabled) return
              const file = event.dataTransfer.files?.[0]
              if (file) void handleImportScriptFile(file)
            }}
          >
            <textarea
              className="wf-source-textarea"
              data-testid="wf-source-script-input"
              aria-label={SOURCE_COPY.script}
              placeholder={SOURCE_COPY.scriptPlaceholder}
              value={script}
              disabled={disabled}
              onChange={(event) => {
                setScriptFileError(null)
                onScriptChange(event.target.value)
              }}
            />
            <div className="wf-source-script-actions">
              <button
                type="button"
                className="wf-source-link"
                data-testid="wf-source-script-upload"
                disabled={disabled || extractingScriptFile}
                onClick={openScriptFilePicker}
              >
                {extractingScriptFile ? '正在读取剧本文件…' : SOURCE_COPY.scriptImportFile}
              </button>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                className="wf-source-link wf-source-switch"
                data-testid="wf-source-video"
                disabled={disabled}
                onClick={() => {
                  setScriptFileError(null)
                  onModeChange('video')
                }}
              >
                {SOURCE_COPY.useVideo}
              </button>
            </div>
            {scriptFileError || error ? (
              <div className="wf-source-error" role="alert">{scriptFileError || error}</div>
            ) : null}
          </div>
          {onSkipScriptRewriteChange ? (
            <label className="wf-source-skip-rewrite">
              <input
                type="checkbox"
                data-testid="wf-source-skip-rewrite"
                checked={skipScriptRewrite}
                disabled={disabled}
                onChange={(event) => onSkipScriptRewriteChange(event.target.checked)}
              />
              <span>跳过改编，直接进入配图（使用原剧本提取资产与分镜）</span>
            </label>
          ) : null}
        </>
      ) : state === 'uploading' ? (
        <div className={`wf-source-status${uploadProgress ? ' has-progress' : ''}`} role="status" aria-live="polite">
          {uploadProgress ? (() => {
            const pct = Math.min(100, Math.max(0, Math.round(uploadProgress.percent)))
            const speedText = formatUploadSpeed(uploadProgress.bytesPerSecond)
            const etaText = formatUploadEta(uploadProgress.etaSeconds)
            const bytesText = uploadProgress.totalBytes > 0
              ? `${formatUploadBytes(uploadProgress.uploadedBytes)} / ${formatUploadBytes(uploadProgress.totalBytes)}`
              : ''
            const modeTag = uploadProgress.mode === 'direct' ? '极速直传' : uploadProgress.mode === 'proxy' ? '中转上传' : ''
            const resumedTag = (uploadProgress.resumedParts ?? 0) > 0 ? '断点续传' : ''
            const statusText = uploadProgress.phase === 'finalizing'
              ? '正在确认视频…'
              : uploadProgress.phase === 'preparing'
                ? '正在准备上传…'
                : `上传中 ${pct}%`
            const detailParts = [bytesText, speedText, etaText, resumedTag, modeTag].filter(Boolean)
            const displayName = uploadingFileName || video?.title || ''
            return (
              <div className="wf-source-progress-box">
                <div className="wf-source-progress-head">
                  <span className="wf-source-progress-title">
                    <AppIcon name="loader" className="h-4 w-4 animate-spin shrink-0" />
                    <span className="wf-source-progress-label">{statusText}</span>
                    {displayName ? <small className="wf-source-progress-file" title={displayName}>{displayName}</small> : null}
                  </span>
                  {onCancelUpload ? (
                    <button
                      type="button"
                      className="wf-source-link wf-source-cancel"
                      data-testid="wf-source-cancel"
                      onClick={onCancelUpload}
                    >
                      取消
                    </button>
                  ) : null}
                </div>
                <div
                  className="wf-source-progress-track"
                  role="progressbar"
                  aria-valuenow={pct}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <div className="wf-source-progress-bar" style={{ width: `${Math.max(2, pct)}%` }} />
                </div>
                {detailParts.length > 0 ? (
                  <small className="wf-source-progress-meta wf-num">{detailParts.join(' · ')}</small>
                ) : null}
              </div>
            )
          })() : (
            <>
              <AppIcon name="loader" className="h-4 w-4 animate-spin" />
              <span>{SOURCE_COPY.uploading}</span>
              {uploadingFileName || video?.title ? <small>{uploadingFileName || video?.title}</small> : null}
            </>
          )}
        </div>
      ) : state === 'ready' && video ? (
        <>
          <div className="wf-source-ready">
            <span className="wf-source-thumb" aria-hidden="true">
              {video.thumbnailUrl
                // eslint-disable-next-line @next/next/no-img-element
                ? <img src={video.thumbnailUrl} alt="" />
                : <AppIcon name="film" className="h-4 w-4" />}
            </span>
            <span className="wf-source-meta">
              <strong title={video.title}>{video.title}</strong>
              {formatDuration(video.durationSec) ? <small>{formatDuration(video.durationSec)}</small> : null}
            </span>
            <button
              type="button"
              className="wf-source-link"
              data-testid="wf-source-clear"
              disabled={disabled}
              onClick={onClearVideo}
            >
              {SOURCE_COPY.replace}
            </button>
          </div>
          {error ? <div className="wf-source-error" role="alert">{error}</div> : null}
        </>
      ) : (
        <div
          className="wf-source-drop"
          onDragOver={(event) => { event.preventDefault(); if (!locked) setDragOver(true) }}
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDrop}
        >
          <button
            type="button"
            className="wf-source-zone"
            data-testid="wf-source-zone"
            disabled={locked}
            onClick={openPicker}
          >
            <AppIcon name="upload" className="h-5 w-5" />
            <span className="wf-source-title">
              {state === 'dragover' ? SOURCE_COPY.dropzoneActive : SOURCE_COPY.dropzone}
            </span>
          </button>
          {state === 'error' && error ? <span className="wf-source-error" role="status">{error}</span> : null}
          <div className="wf-source-links">
            <button type="button" className="wf-source-link" data-testid="wf-source-pick" disabled={locked} onClick={openPicker}>
              {SOURCE_COPY.pick}
            </button>
            <span aria-hidden="true">·</span>
            <button type="button" className="wf-source-link" data-testid="wf-source-script" disabled={disabled} onClick={() => onModeChange('script')}>
              {SOURCE_COPY.script}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
