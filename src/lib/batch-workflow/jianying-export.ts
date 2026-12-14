import { createHash, randomUUID } from 'node:crypto'
import type {
  BatchItemDTO,
  StoryboardShotItem,
  VideoGenShotEntry,
  VideoShotTake,
  WorkflowExportKind,
} from './types'

export const DRAFT_PATH_PLACEHOLDER = '##_draftpath_placeholder_0E685133-18CE-45ED-8CB8-2904A212EC80_##'

export interface ReadyWorkflowExportClip {
  orderIndex: number
  shotId: string
  shotIndex: number
  title: string
  selectedTakeIndex: number
  takeIndex: number
  assetId?: string | null
  materialId?: string | null
  storageKey: string | null
  videoUrl: string | null
  posterUrl: string | null
  estimatedDurationSec: number
  dialogue: string
  onscreenText: string
  subtitleText: string
  visualDescription: string
  videoPrompt: string
  shotType: string
  cameraMovement: string
  /** JianYing / FCPXML filename inside materials/video/, e.g. S01_开场.mp4 */
  jianyingFileName: string
  /** Clips ZIP filename, e.g. 01_开场.mp4 */
  clipsZipFileName: string
}

export interface ProbedWorkflowExportClip {
  shotId: string
  shotIndex: number
  title: string
  fileName: string
  /** Actual probed duration in seconds (from ffprobe). */
  durationSec: number
  width: number
  height: number
  fps?: number
  hasAudio: boolean
  subtitleText?: string
  dialogue?: string
  onscreenText?: string
  visualDescription?: string
  videoPrompt?: string
}

export interface JianyingDraftFilesOutput {
  draftId: string
  folderName: string
  totalDurationUs: number
  totalDurationMs: number
  draftContent: Record<string, unknown>
  draftMetaInfo: Record<string, unknown>
  draftContentJson: string
  draftMetaInfoJson: string
  timelineFcpxml: string
  subtitlesSrt: string
  macImportCommand: string
  windowsImportBat: string
  readmeTxt: string
}

export function sanitizeExportFileName(raw: string | null | undefined, maxLen = 40): string {
  const cleaned = String(raw || '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/[\/\\:*?"<>|$`(){}%!;&|'^~]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '')
  if (!cleaned) return 'untitled'
  const truncated = Array.from(cleaned).slice(0, Math.max(4, maxLen)).join('').replace(/[. ]+$/g, '')
  return truncated || 'untitled'
}

export function resolveAdoptedReadyTake(shot: VideoGenShotEntry): { take: VideoShotTake; takeArrayIndex: number } | null {
  const takes = Array.isArray(shot.takes) ? shot.takes : []
  if (takes.length === 0) return null
  if (shot.selectedTakeIndex >= 0 && shot.selectedTakeIndex < takes.length) {
    const selected = takes[shot.selectedTakeIndex]
    if (selected?.status === 'ready' && (selected.storageKey || selected.videoUrl)) {
      return { take: selected, takeArrayIndex: shot.selectedTakeIndex }
    }
  }
  for (let idx = takes.length - 1; idx >= 0; idx -= 1) {
    const candidate = takes[idx]
    if (candidate?.status === 'ready' && (candidate.storageKey || candidate.videoUrl)) {
      return { take: candidate, takeArrayIndex: idx }
    }
  }
  return null
}

export function collectReadyWorkflowExportClips(
  item: Pick<BatchItemDTO, 'stageOutputs'>,
): ReadyWorkflowExportClip[] {
  const s5Shots = Array.isArray(item.stageOutputs.video_gen?.shots)
    ? [...item.stageOutputs.video_gen!.shots]
    : []
  if (s5Shots.length === 0) return []
  s5Shots.sort((a, b) => a.shotIndex - b.shotIndex)

  const storyboardByShotId = new Map<string, StoryboardShotItem>(
    (item.stageOutputs.storyboard?.shots || []).map((shot) => [shot.shotId, shot]),
  )

  const ready: ReadyWorkflowExportClip[] = []
  for (const shot of s5Shots) {
    const adopted = resolveAdoptedReadyTake(shot)
    if (!adopted) continue
    const sb = storyboardByShotId.get(shot.shotId)
    const orderIndex = ready.length + 1
    const pad = String(orderIndex).padStart(2, '0')
    const rawTitle = (shot.title || sb?.title || `镜头${shot.shotIndex}`).trim()
    const safeTitle = sanitizeExportFileName(rawTitle, 32)
    const dialogue = (sb?.dialogue || '').trim()
    const onscreenText = (sb?.onscreenText || '').trim()
    const subtitleText = dialogue || onscreenText

    ready.push({
      orderIndex,
      shotId: shot.shotId,
      shotIndex: shot.shotIndex,
      title: rawTitle,
      selectedTakeIndex: adopted.takeArrayIndex,
      takeIndex: adopted.take.takeIndex,
      assetId: adopted.take.assetId || null,
      materialId: adopted.take.materialId || null,
      storageKey: adopted.take.storageKey || null,
      videoUrl: adopted.take.videoUrl || null,
      posterUrl: adopted.take.posterUrl || null,
      estimatedDurationSec: adopted.take.durationSec || shot.durationSec || sb?.durationSec || 5,
      dialogue,
      onscreenText,
      subtitleText,
      visualDescription: (sb?.visualDescription || '').trim(),
      videoPrompt: (adopted.take.prompt || shot.prompt || sb?.videoPrompt || '').trim(),
      shotType: (sb?.shotType || '').trim(),
      cameraMovement: (sb?.cameraMovement || '').trim(),
      jianyingFileName: `S${pad}_${safeTitle}.mp4`,
      clipsZipFileName: `${pad}_${safeTitle}.mp4`,
    })
  }
  return ready
}

export function computeWorkflowExportFingerprint(params: {
  title: string
  kind: WorkflowExportKind
  burnSubtitles?: boolean
  clips: ReadonlyArray<Pick<ReadyWorkflowExportClip, 'shotId' | 'selectedTakeIndex' | 'storageKey' | 'videoUrl' | 'subtitleText'>>
}): string {
  const payload = {
    v: 1,
    title: params.title.trim(),
    kind: params.kind,
    burnSubtitles: params.kind === 'final_mp4' ? Boolean(params.burnSubtitles) : false,
    clips: params.clips.map((clip) => ({
      shotId: clip.shotId,
      selectedTakeIndex: clip.selectedTakeIndex,
      storageKey: clip.storageKey || '',
      videoUrl: clip.storageKey ? '' : (clip.videoUrl || ''),
      subtitleText: clip.subtitleText || '',
    })),
  }
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex')
}

export function formatSrtTimestamp(msInput: number): string {
  const ms = Math.max(0, Math.round(msInput))
  const hours = Math.floor(ms / 3_600_000)
  const minutes = Math.floor((ms % 3_600_000) / 60_000)
  const seconds = Math.floor((ms % 60_000) / 1_000)
  const millis = ms % 1_000
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')},${String(millis).padStart(3, '0')}`
}

export function buildWorkflowSubtitlesSrt(
  clips: ReadonlyArray<Pick<ProbedWorkflowExportClip, 'durationSec' | 'subtitleText' | 'dialogue' | 'onscreenText'>>,
): string {
  const entries: string[] = []
  let cursorMs = 0
  let seq = 1
  for (const clip of clips) {
    const durMs = Math.max(1, Math.round(clip.durationSec * 1_000))
    const text = (clip.subtitleText ?? clip.dialogue ?? clip.onscreenText ?? '').trim()
    if (text) {
      const start = formatSrtTimestamp(cursorMs)
      const end = formatSrtTimestamp(cursorMs + durMs)
      entries.push(`${seq}\n${start} --> ${end}\n${text}`)
      seq += 1
    }
    cursorMs += durMs
  }
  if (entries.length === 0) return ''
  return `\uFEFF${entries.join('\n\n')}\n`
}

export function buildStoryboardScriptTxt(
  title: string,
  clips: ReadonlyArray<ProbedWorkflowExportClip>,
): string {
  const lines: string[] = [
    `作品标题：${title}`,
    `导出镜头数：${clips.length}`,
    `总时长：${(clips.reduce((sum, c) => sum + c.durationSec, 0)).toFixed(2)}s`,
    '============================================================',
    '',
  ]
  let cursorSec = 0
  for (let i = 0; i < clips.length; i += 1) {
    const c = clips[i]
    const startLabel = formatSrtTimestamp(cursorSec * 1_000).replace(',', '.')
    const endLabel = formatSrtTimestamp((cursorSec + c.durationSec) * 1_000).replace(',', '.')
    lines.push(`[${String(i + 1).padStart(2, '0')}] ${c.title} (${c.fileName})`)
    lines.push(`时间段：${startLabel} - ${endLabel}（实测 ${c.durationSec.toFixed(2)}s · ${c.width}x${c.height}）`)
    if (c.dialogue) lines.push(`台词对白：${c.dialogue}`)
    if (c.onscreenText) lines.push(`画面字幕：${c.onscreenText}`)
    if (c.visualDescription) lines.push(`画面描述：${c.visualDescription}`)
    if (c.videoPrompt) lines.push(`生视频提示词：${c.videoPrompt}`)
    lines.push('')
    cursorSec += c.durationSec
  }
  return `${lines.join('\n')}\n`
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function uppercaseUuid(): string {
  return randomUUID().toUpperCase()
}

export function buildTimelineFcpxml(params: {
  title: string
  width: number
  height: number
  fps?: number
  clips: ReadonlyArray<ProbedWorkflowExportClip>
}): string {
  const fps = params.fps && params.fps > 0 ? Math.round(params.fps) : 30
  const frameDuration = fps === 30 ? '100/3000s' : `1/${fps}s`
  const clipFrames = params.clips.map((clip) => Math.max(1, Math.round(clip.durationSec * fps)))
  const totalFrames = clipFrames.reduce((sum, f) => sum + f, 0)
  const hasAnySubtitle = params.clips.some((clip) => Boolean((clip.subtitleText ?? clip.dialogue ?? clip.onscreenText ?? '').trim()))

  const assetResources = params.clips.map((clip, idx) => {
    const assetId = `a${idx + 1}`
    const frames = clipFrames[idx]
    const safeSrc = `./materials/video/${encodeURIComponent(clip.fileName).replace(/%2F/gi, '/')}`
    return `    <asset id="${assetId}" name="${escapeXml(clip.fileName)}" uid="${uppercaseUuid()}" src="file:${escapeXml(safeSrc)}" start="0s" duration="${frames}/${fps}s" hasVideo="1" format="r1"${clip.hasAudio ? ' hasAudio="1" audioSources="1" audioChannels="2" audioRate="48000"' : ' hasAudio="0"'} />`
  })

  if (hasAnySubtitle) {
    assetResources.push(
      '    <effect id="r-title" name="Basic Title" uid=".../Titles.localized/Bumper:Opener.localized/Basic Title.localized/Basic Title.moti" />',
    )
  }

  let offsetFrames = 0
  const spineItems: string[] = []
  for (let idx = 0; idx < params.clips.length; idx += 1) {
    const clip = params.clips[idx]
    const frames = clipFrames[idx]
    const clipLabel = `S${String(idx + 1).padStart(2, '0')} · ${clip.title}`
    const subtitle = (clip.subtitleText ?? clip.dialogue ?? clip.onscreenText ?? '').trim()
    if (subtitle) {
      const styleId = `ts${idx + 1}`
      spineItems.push(
        `          <asset-clip ref="a${idx + 1}" offset="${offsetFrames}/${fps}s" name="${escapeXml(clipLabel)}" start="0s" duration="${frames}/${fps}s" format="r1">`,
        `            <title ref="r-title" lane="1" offset="0s" name="${escapeXml(subtitle.slice(0, 24))}" start="0s" duration="${frames}/${fps}s">`,
        `              <text>`,
        `                <text-style ref="${styleId}">${escapeXml(subtitle)}</text-style>`,
        `              </text>`,
        `              <text-style-def id="${styleId}">`,
        `                <text-style font="PingFang SC" fontSize="48" fontColor="1 1 1 1" strokeColor="0 0 0 1" strokeWidth="2" alignment="center" />`,
        `              </text-style-def>`,
        `            </title>`,
        `          </asset-clip>`,
      )
    } else {
      spineItems.push(
        `          <asset-clip ref="a${idx + 1}" offset="${offsetFrames}/${fps}s" name="${escapeXml(clipLabel)}" start="0s" duration="${frames}/${fps}s" format="r1" />`,
      )
    }
    offsetFrames += frames
  }

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE fcpxml>',
    '<fcpxml version="1.9">',
    '  <resources>',
    `    <format id="r1" name="FFVideoFormat${params.width}x${params.height}p${fps}" frameDuration="${frameDuration}" width="${params.width}" height="${params.height}" colorSpace="1-1-1 (Rec. 709)" />`,
    ...assetResources,
    '  </resources>',
    '  <library>',
    `    <event name="${escapeXml(params.title)}">`,
    `      <project name="${escapeXml(params.title)}">`,
    `        <sequence format="r1" duration="${totalFrames}/${fps}s" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k">`,
    '          <spine>',
    ...spineItems,
    '          </spine>',
    '        </sequence>',
    '      </project>',
    '    </event>',
    '  </library>',
    '</fcpxml>',
    '',
  ].join('\n')
}

export function buildMacImportCommand(_safeFolderName?: string): string {
  return [
    '#!/bin/bash',
    'set -euo pipefail',
    'SRC_DIR="$(cd "$(dirname "$0")" && pwd)"',
    'BASE_NAME="$(basename "$SRC_DIR")"',
    'TS="$(date +%Y%m%d_%H%M%S)"',
    'TARGET_ROOT=""',
    'if [ -d "$HOME/Movies/JianyingPro/User Data/Projects/com.lveditor.draft" ]; then',
    '  TARGET_ROOT="$HOME/Movies/JianyingPro/User Data/Projects/com.lveditor.draft"',
    'elif [ -d "$HOME/Movies/CapCut/User Data/Projects/com.lveditor.draft" ]; then',
    '  TARGET_ROOT="$HOME/Movies/CapCut/User Data/Projects/com.lveditor.draft"',
    'else',
    '  TARGET_ROOT="$HOME/Movies/JianyingPro/User Data/Projects/com.lveditor.draft"',
    '  mkdir -p "$TARGET_ROOT"',
    'fi',
    'DEST_DIR="$TARGET_ROOT/${BASE_NAME:-lanmiao_draft}_${TS}"',
    'mkdir -p "$DEST_DIR"',
    'cp -R "$SRC_DIR/"* "$DEST_DIR/"',
    'xattr -dr com.apple.quarantine "$DEST_DIR" 2>/dev/null || true',
    'echo "========================================"',
    'echo "已成功导入到剪映草稿目录："',
    'echo "$DEST_DIR"',
    'echo "打开或重启剪映专业版，即可在首页草稿箱看到本工程。"',
    'echo "注：如使用剪映 6.0 及以上版本未显示，请在剪映右上角「设置」开启「导入工程」，然后导入本目录内的 timeline.fcpxml。"',
    'echo "========================================"',
    '',
  ].join('\n')
}

export function buildWindowsImportBat(_safeFolderName?: string): string {
  return [
    '@echo off',
    'chcp 65001 >nul',
    'setlocal disabledelayedexpansion',
    'set "SRC_DIR=%~dp0"',
    'if "%SRC_DIR:~-1%"=="\\" set "SRC_DIR=%SRC_DIR:~0,-1%"',
    'for %%I in ("%SRC_DIR%") do set "BASE_NAME=%%~nxI"',
    'if "%BASE_NAME%"=="" set "BASE_NAME=lanmiao_draft"',
    'set "TARGET_ROOT=%LOCALAPPDATA%\\JianyingPro\\User Data\\Projects\\com.lveditor.draft"',
    'if not exist "%TARGET_ROOT%" (',
    '  if exist "%LOCALAPPDATA%\\CapCut\\User Data\\Projects\\com.lveditor.draft" (',
    '    set "TARGET_ROOT=%LOCALAPPDATA%\\CapCut\\User Data\\Projects\\com.lveditor.draft"',
    '  ) else (',
    '    mkdir "%TARGET_ROOT%"',
    '  )',
    ')',
    'for /f "tokens=1-4 delims=/.- " %%a in ("%date%") do set "D=%%a%%b%%c"',
    'set "T=%time: =0%"',
    'set "T=%T::=%"',
    'set "T=%T:.=%"',
    'set "DEST_DIR=%TARGET_ROOT%\\%BASE_NAME%_%D%_%T:~0,6%"',
    'mkdir "%DEST_DIR%"',
    'xcopy "%SRC_DIR%\\*" "%DEST_DIR%\\" /E /I /Y >nul',
    'echo ========================================',
    'echo 已成功导入到剪映草稿目录：',
    'echo %DEST_DIR%',
    'echo 打开或重启剪映专业版，即可在首页草稿箱看到本工程。',
    'echo 注：如使用剪映 6.0 及以上版本未显示，请在剪映右上角「设置」开启「导入工程」，然后导入本目录内的 timeline.fcpxml。',
    'echo ========================================',
    'pause',
    '',
  ].join('\r\n')
}

export function buildJianyingReadmeTxt(title: string): string {
  return [
    `《${title}》剪映工程包 — 导入使用说明`,
    '============================================================',
    '',
    '【方式一：剪映专业版 5.9 及以下版本（一键导入原生草稿）】',
    '1. 先将本 ZIP 压缩包完整解压到一个文件夹；',
    '2. Mac 用户双击「一键导入剪映(Mac).command」，Windows 用户双击「一键导入剪映(Windows).bat」；',
    '3. 打开或重启剪映专业版，首页草稿箱即会出现本工程（包含完整视频轨、实测时间线与原生字幕轨，零素材缺失）。',
    '',
    '【方式二：剪映专业版 6.0 及以上 / Premiere / DaVinci Resolve / FCPX】',
    '1. 在剪映右上角「设置 → 全局设置」中开启「导入工程」开关；',
    '2. 在剪映首页点击「导入工程」，选择本文件夹内的 timeline.fcpxml；',
    '3. 若需独立字幕轨，可在剪映「文本 → 导入字幕」中选择本文件夹内的 subtitles.srt。',
    '',
    '（注：请保持 timeline.fcpxml 与 materials/video/ 目录处于同一文件夹内，勿单独移动。）',
    '',
  ].join('\n')
}

export function buildJianyingDraftFiles(params: {
  draftId?: string
  title: string
  width: number
  height: number
  fps?: number
  clips: ReadonlyArray<ProbedWorkflowExportClip>
  nowUs?: number
}): JianyingDraftFilesOutput {
  const draftId = (params.draftId || uppercaseUuid()).toUpperCase()
  const fps = params.fps && params.fps > 0 ? Math.round(params.fps) : 30
  const nowUs = typeof params.nowUs === 'number' && Number.isFinite(params.nowUs)
    ? Math.round(params.nowUs)
    : Date.now() * 1_000
  const nowSec = Math.floor(nowUs / 1_000_000)
  const safeBaseTitle = sanitizeExportFileName(params.title, 34)
  const folderName = `${safeBaseTitle}_剪映工程`

  const videos: Record<string, unknown>[] = []
  const texts: Record<string, unknown>[] = []
  const speeds: Record<string, unknown>[] = []
  const canvases: Record<string, unknown>[] = []
  const soundChannelMappings: Record<string, unknown>[] = []
  const vocalSeparations: Record<string, unknown>[] = []
  const videoSegments: Record<string, unknown>[] = []
  const textSegments: Record<string, unknown>[] = []
  const metaVideoEntries: Record<string, unknown>[] = []

  let cursorUs = 0

  for (let idx = 0; idx < params.clips.length; idx += 1) {
    const clip = params.clips[idx]
    const durUs = Math.max(1, Math.round(clip.durationSec * 1_000_000))
    const startUs = cursorUs
    cursorUs += durUs

    const videoId = uppercaseUuid()
    const speedId = uppercaseUuid()
    const canvasId = uppercaseUuid()
    const soundChannelMappingId = uppercaseUuid()
    const vocalSeparationId = uppercaseUuid()
    const segmentId = uppercaseUuid()
    const relativeMaterialPath = `${DRAFT_PATH_PLACEHOLDER}/materials/video/${clip.fileName}`

    videos.push({
      id: videoId,
      type: 'video',
      path: relativeMaterialPath,
      material_name: clip.fileName,
      category_id: '',
      category_name: 'local',
      check_flag: 63487,
      crop: {
        lower_left_x: 0.0,
        lower_left_y: 1.0,
        lower_right_x: 1.0,
        lower_right_y: 1.0,
        upper_left_x: 0.0,
        upper_left_y: 0.0,
        upper_right_x: 1.0,
        upper_right_y: 0.0,
      },
      crop_ratio: 'free',
      crop_scale: 1.0,
      duration: durUs,
      extra_type_option: 0,
      formula_id: '',
      freeze: null,
      has_audio: clip.hasAudio,
      height: clip.height,
      width: clip.width,
      intensifies_audio_path: '',
      intensifies_path: '',
      is_ai_generate_content: false,
      is_copyright: false,
      is_text_edit_overdub: false,
      is_unified_beauty_mode: false,
      local_id: '',
      local_material_id: '',
      material_id: '',
      material_url: '',
      matting: {
        flag: 0,
        has_use_quick_brush: false,
        has_use_quick_eraser: false,
        interactiveTime: [],
        path: '',
        strokes: [],
      },
      media_path: '',
      object_locked: null,
      origin_material_id: '',
      picture_from: 'none',
      picture_set_category_id: '',
      picture_set_category_name: '',
      request_id: '',
      reverse_intensifies_path: '',
      reverse_path: '',
      smart_motion: null,
      source: 0,
      source_platform: 0,
      stable: {
        matrix_path: '',
        stable_level: 0,
        time_range: { duration: 0, start: 0 },
      },
      team_id: '',
      video_algorithm: {
        algorithms: [],
        deflicker: null,
        motion_blur_config: null,
        noise_reduction: null,
        path: '',
        quality_enhance: null,
        time_range: null,
      },
    })

    speeds.push({
      curve_speed: null,
      id: speedId,
      mode: 0,
      speed: 1.0,
      type: 'speed',
    })

    canvases.push({
      album_image: '',
      blur: 0.0,
      color: '',
      id: canvasId,
      image: '',
      image_id: '',
      image_name: '',
      source_platform: 0,
      team_id: '',
      type: 'canvas_color',
    })

    soundChannelMappings.push({
      audio_channel_mapping: 0,
      id: soundChannelMappingId,
      is_config_open: false,
      type: '',
    })

    vocalSeparations.push({
      choice: 0,
      id: vocalSeparationId,
      production_path: '',
      removed_sounds: [],
      time_range: null,
      type: 'vocal_separation',
    })

    videoSegments.push({
      cartoon: false,
      clip: {
        alpha: 1.0,
        flip: { horizontal: false, vertical: false },
        rotation: 0.0,
        scale: { x: 1.0, y: 1.0 },
        transform: { x: 0.0, y: 0.0 },
      },
      common_keyframes: [],
      enable_adjust: true,
      enable_color_curves: true,
      enable_color_match_adjust: false,
      enable_color_wheels: true,
      enable_lut: true,
      enable_smart_color_adjust: false,
      extra_material_refs: [speedId, canvasId, soundChannelMappingId, vocalSeparationId],
      group_id: '',
      hdr_settings: { intensity: 1.0, mode: 1, nits: 1000 },
      id: segmentId,
      intensifies_audio: false,
      is_placeholder: false,
      is_tone_modify: false,
      keyframe_refs: [],
      last_nonzero_volume: 1.0,
      material_id: videoId,
      render_index: 0,
      responsive_layout: {
        enable: false,
        horizontal_pos_layout: 0,
        size_layout: 0,
        target_follow: '',
        vertical_pos_layout: 0,
      },
      reverse: false,
      source_timerange: { start: 0, duration: durUs },
      speed: 1.0,
      target_timerange: { start: startUs, duration: durUs },
      template_id: '',
      template_scene: 'default',
      track_attribute: 0,
      track_render_index: 0,
      uniform_scale: { on: true, value: 1.0 },
      visible: true,
      volume: 1.0,
    })

    metaVideoEntries.push({
      create_time: nowSec,
      duration: durUs,
      extra_info: clip.fileName,
      file_Path: relativeMaterialPath,
      height: clip.height,
      id: uppercaseUuid(),
      import_time: nowSec,
      import_time_ms: nowUs,
      item_source: 1,
      md5: '',
      metetype: 'video',
      roughcut_time_range: { duration: durUs, start: 0 },
      sub_time_range: { duration: -1, start: -1 },
      type: 0,
      width: clip.width,
    })

    const subtitle = (clip.subtitleText ?? clip.dialogue ?? clip.onscreenText ?? '').trim()
    if (subtitle) {
      const textId = uppercaseUuid()
      const textSegId = uppercaseUuid()
      const richContent = JSON.stringify({
        text: subtitle,
        styles: [
          {
            fill: {
              alpha: 1.0,
              content: {
                render_type: 'solid',
                solid: { alpha: 1.0, color: [1.0, 1.0, 1.0] },
              },
            },
            strokes: [
              {
                content: {
                  solid: { alpha: 1.0, color: [0.0, 0.0, 0.0] },
                },
                width: 0.08,
              },
            ],
            font: { id: '', path: '' },
            size: 7.0,
            range: [0, subtitle.length],
          },
        ],
      })

      texts.push({
        add_type: 2,
        alignment: 1,
        background_alpha: 1.0,
        background_color: '',
        background_height: 0.14,
        background_horizontal_offset: 0.0,
        background_round_radius: 0.0,
        background_style: 0,
        background_vertical_offset: 0.0,
        background_width: 0.14,
        bold_width: 0.0,
        border_alpha: 1.0,
        border_color: '#000000',
        border_width: 0.08,
        check_flag: 7,
        content: richContent,
        font_category_id: '',
        font_category_name: '',
        font_id: '',
        font_name: '',
        font_path: '',
        font_resource_id: '',
        font_size: 7.0,
        font_source_platform: 0,
        font_team_id: '',
        font_title: 'none',
        font_url: '',
        fonts: [],
        global_alpha: 1.0,
        group_id: '',
        has_shadow: false,
        id: textId,
        initial_scale: 1.0,
        is_rich_text: false,
        italic_degree: 0,
        ktv_color: '',
        language: '',
        layer_weight: 1,
        letter_spacing: 0.0,
        line_feed: 1,
        line_max_width: 0.82,
        line_spacing: 0.02,
        name: '',
        preset_category: '',
        preset_category_id: '',
        preset_has_set_alignment: false,
        preset_id: '',
        preset_index: 0,
        preset_name: '',
        recognize_task_id: '',
        recognize_type: 0,
        relevance_segment: [],
        shadow_alpha: 0.9,
        shadow_angle: -45.0,
        shadow_color: '',
        shadow_distance: 5.0,
        shadow_point: { x: 0.6363961030678928, y: -0.6363961030678928 },
        shadow_smoothing: 0.45,
        shape_clip_x: false,
        shape_clip_y: false,
        style_name: '',
        sub_type: 0,
        subtitle_keywords: null,
        text_alpha: 1.0,
        text_color: '#FFFFFF',
        text_curve: null,
        text_preset_resource_id: '',
        text_size: 30,
        text_to_audio_ids: [],
        tts_auto_update: false,
        type: 'subtitle',
        typesetting: 0,
        underline: false,
        underline_offset: 0.22,
        underline_width: 0.05,
        use_effect_default_color: true,
        words: { end_time: [], start_time: [], text: [] },
      })

      textSegments.push({
        cartoon: false,
        clip: {
          alpha: 1.0,
          flip: { horizontal: false, vertical: false },
          rotation: 0.0,
          scale: { x: 1.0, y: 1.0 },
          transform: { x: 0.0, y: -0.78 },
        },
        common_keyframes: [],
        enable_adjust: false,
        enable_color_curves: true,
        enable_color_match_adjust: false,
        enable_color_wheels: true,
        enable_lut: false,
        enable_smart_color_adjust: false,
        extra_material_refs: [],
        group_id: '',
        id: textSegId,
        intensifies_audio: false,
        is_placeholder: false,
        is_tone_modify: false,
        keyframe_refs: [],
        last_nonzero_volume: 1.0,
        material_id: textId,
        render_index: 14000,
        responsive_layout: {
          enable: false,
          horizontal_pos_layout: 0,
          size_layout: 0,
          target_follow: '',
          vertical_pos_layout: 0,
        },
        reverse: false,
        source_timerange: null,
        speed: 1.0,
        target_timerange: { start: startUs, duration: durUs },
        template_id: '',
        template_scene: 'default',
        track_attribute: 0,
        track_render_index: 1,
        uniform_scale: { on: true, value: 1.0 },
        visible: true,
        volume: 1.0,
      })
    }
  }

  const totalDurationUs = cursorUs
  const totalDurationMs = Math.round(totalDurationUs / 1_000)

  const tracks: Record<string, unknown>[] = [
    {
      attribute: 0,
      flag: 0,
      id: uppercaseUuid(),
      is_default_name: true,
      name: '',
      segments: videoSegments,
      type: 'video',
    },
  ]
  if (textSegments.length > 0) {
    tracks.push({
      attribute: 0,
      flag: 0,
      id: uppercaseUuid(),
      is_default_name: true,
      name: '',
      segments: textSegments,
      type: 'text',
    })
  }

  const draftContent: Record<string, unknown> = {
    canvas_config: {
      height: params.height,
      ratio: 'original',
      width: params.width,
    },
    color_space: 0,
    config: {
      adjust_max_index: 1,
      attachment_info: [],
      combination_max_index: 1,
      export_range: null,
      extract_audio_last_index: 1,
      lyrics_recognition_id: '',
      lyrics_sync: true,
      lyrics_taskinfo: [],
      maintrack_adsorb: true,
      material_save_mode: 0,
      multi_language_current: 'none',
      multi_language_list: [],
      multi_language_main: 'none',
      multi_language_mode: 'none',
      original_sound_last_index: 1,
      record_audio_last_index: 1,
      sticker_max_index: 1,
      subtitle_keywords_config: null,
      subtitle_recognition_id: '',
      subtitle_sync: true,
      subtitle_taskinfo: [],
      system_font_list: [],
      video_mute: false,
      zoom_info_params: null,
    },
    cover: null,
    create_time: nowSec,
    duration: totalDurationUs,
    extra_info: null,
    fps,
    free_render_index_mode_on: false,
    group_container: null,
    id: draftId,
    is_drop_frame_timecode: false,
    keyframe_graph_list: [],
    keyframes: {
      adjusts: [],
      audios: [],
      effects: [],
      filters: [],
      handwrites: [],
      stickers: [],
      texts: [],
      videos: [],
    },
    last_modified_platform: {
      app_id: 3704,
      app_source: 'lv',
      app_version: '5.9.0',
      os: 'all',
    },
    materials: {
      videos,
      audios: [],
      texts,
      speeds,
      canvases,
      sound_channel_mappings: soundChannelMappings,
      vocal_separations: vocalSeparations,
      material_animations: [],
      material_colors: [],
      placeholders: [],
      transitions: [],
      video_effects: [],
      filters: [],
      stickers: [],
      audio_fades: [],
      beats: [],
      loudnesses: [],
      effects: [],
      hsl: [],
      chromas: [],
      common_mask: [],
      tail_leaders: [],
      digital_humans: [],
      green_screens: [],
    },
    mutable_config: null,
    name: params.title,
    new_version: '110.0.0',
    platform: {
      app_id: 3704,
      app_source: 'lv',
      app_version: '5.9.0',
      os: 'all',
    },
    relationships: [],
    render_index_track_mode_on: false,
    retouch_cover: null,
    source: 'default',
    static_cover_image_path: '',
    time_marks: null,
    tracks,
    update_time: nowSec,
    version: 360000,
  }

  const draftMetaInfo: Record<string, unknown> = {
    cloud_package_completed_time: '',
    draft_cloud_capcut_purchase_info: '',
    draft_cloud_last_action_download: false,
    draft_cloud_materials: [],
    draft_cloud_purchase_info: '',
    draft_cloud_template_id: '',
    draft_cloud_tutorial_info: '',
    draft_cloud_videocut_purchase_info: '',
    draft_cover: 'draft_cover.jpg',
    draft_deeplink_url: '',
    draft_enterprise_info: {
      draft_enterprise_extra: '',
      draft_enterprise_id: '',
      draft_enterprise_name: '',
      enterprise_material: [],
    },
    draft_fold_path: '',
    draft_id: draftId,
    draft_is_ai_packaging_used: false,
    draft_is_ai_shorts: false,
    draft_is_ai_translate: false,
    draft_is_article_video_draft: false,
    draft_is_from_deeplink: 'false',
    draft_is_invisible: false,
    draft_materials: [
      { type: 0, value: metaVideoEntries },
      { type: 1, value: [] },
      { type: 2, value: [] },
      { type: 3, value: [] },
      { type: 6, value: [] },
      { type: 7, value: [] },
      { type: 8, value: [] },
    ],
    draft_materials_copied_info: [],
    draft_name: params.title,
    draft_new_version: '',
    draft_removable_storage_device: '',
    draft_root_path: '',
    draft_segment_extra_info: [],
    draft_timeline_materials_size_: 0,
    draft_type: '',
    tm_draft_cloud_completed: '',
    tm_draft_cloud_modified: 0,
    tm_draft_create: nowUs,
    tm_draft_modified: nowUs,
    tm_draft_removed: 0,
    tm_duration: totalDurationUs,
  }

  const timelineFcpxml = buildTimelineFcpxml({
    title: params.title,
    width: params.width,
    height: params.height,
    fps,
    clips: params.clips,
  })
  const subtitlesSrt = buildWorkflowSubtitlesSrt(params.clips)
  const macImportCommand = buildMacImportCommand(folderName)
  const windowsImportBat = buildWindowsImportBat(folderName)
  const readmeTxt = buildJianyingReadmeTxt(params.title)

  return {
    draftId,
    folderName,
    totalDurationUs,
    totalDurationMs,
    draftContent,
    draftMetaInfo,
    draftContentJson: `${JSON.stringify(draftContent, null, 2)}\n`,
    draftMetaInfoJson: `${JSON.stringify(draftMetaInfo, null, 2)}\n`,
    timelineFcpxml,
    subtitlesSrt,
    macImportCommand,
    windowsImportBat,
    readmeTxt,
  }
}
