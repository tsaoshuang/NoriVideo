import { describe, expect, it } from 'vitest'
import {
  buildJianyingDraftFiles,
  buildMacImportCommand,
  buildWindowsImportBat,
  buildWorkflowSubtitlesSrt,
  computeWorkflowExportFingerprint,
  DRAFT_PATH_PLACEHOLDER,
  sanitizeExportFileName,
  type ProbedWorkflowExportClip,
  type ReadyWorkflowExportClip,
} from '@/lib/batch-workflow/jianying-export'

const SAMPLE_CLIPS: ProbedWorkflowExportClip[] = [
  {
    shotId: 'shot-1',
    shotIndex: 1,
    title: '暴雨夜开场',
    fileName: 'S01_暴雨夜开场.mp4',
    durationSec: 4.96,
    width: 720,
    height: 1280,
    fps: 30,
    hasAudio: true,
    subtitleText: '暴雨夜里，谁在敲门？',
    dialogue: '暴雨夜里，谁在敲门？',
  },
  {
    shotId: 'shot-2',
    shotIndex: 2,
    title: '走廊特写<空镜>',
    fileName: 'S02_走廊特写_空镜_.mp4',
    durationSec: 5.12,
    width: 720,
    height: 1280,
    fps: 30,
    hasAudio: false,
    subtitleText: '',
  },
  {
    shotId: 'shot-3',
    shotIndex: 3,
    title: '反转登场 & 字幕',
    fileName: 'S03_反转登场_字幕.mp4',
    durationSec: 3.5,
    width: 720,
    height: 1280,
    fps: 30,
    hasAudio: true,
    subtitleText: '别回头，我一直在你身后！',
    dialogue: '别回头，我一直在你身后！',
  },
]

const REQUIRED_MATERIALS_ARRAYS = [
  'videos',
  'texts',
  'audios',
  'speeds',
  'canvases',
  'sound_channel_mappings',
  'vocal_separations',
  'transitions',
  'video_effects',
  'effects',
  'filters',
  'stickers',
  'beats',
  'material_animations',
  'placeholders',
  'loudnesses',
  'tail_leaders',
  'digital_humans',
  'chromas',
  'green_screens',
] as const

describe('jianying-export generator', () => {
  it('generates a complete JianYing 5.x draft_content + draft_meta_info with strict microsecond timeline & 1:1 extra_material_refs', () => {
    const out = buildJianyingDraftFiles({
      title: '霸总短剧: 第一集/暴雨夜',
      clips: SAMPLE_CLIPS,
      width: 720,
      height: 1280,
      fps: 30,
      nowUs: 1_760_000_000_000_000,
    })

    // Exact microsecond sum: 4.96s + 5.12s + 3.50s = 13.58s = 13_580_000 us
    expect(out.totalDurationUs).toBe(13_580_000)
    expect(out.totalDurationMs).toBe(13_580)

    const draft = JSON.parse(out.draftContentJson) as {
      id: string
      duration: number
      canvas_config: { width: number; height: number; ratio: string }
      materials: Record<string, Array<Record<string, unknown>>>
      tracks: Array<{
        type: string
        segments: Array<{
          material_id: string
          extra_material_refs: string[]
          target_timerange: { start: number; duration: number }
          source_timerange: { start: number; duration: number }
          clip?: { transform?: { x: number; y: number } }
        }>
      }>
    }
    const meta = JSON.parse(out.draftMetaInfoJson) as {
      draft_id: string
      draft_cover: string
      tm_duration: number
    }

    expect(draft.duration).toBe(13_580_000)
    expect(draft.canvas_config.width).toBe(720)
    expect(draft.canvas_config.height).toBe(1280)
    expect(meta.draft_id).toBe(draft.id)
    expect(meta.tm_duration).toBe(13_580_000)
    expect(meta.draft_cover).toBe('draft_cover.jpg')

    // All 20 required materials arrays exist
    for (const key of REQUIRED_MATERIALS_ARRAYS) {
      expect(Array.isArray(draft.materials[key])).toBe(true)
    }

    // All video paths strictly use JianYing placeholder prefix and never leak server absolute paths
    const videos = draft.materials.videos
    expect(videos).toHaveLength(3)
    for (const v of videos) {
      const videoPath = String(v.path || '')
      expect(videoPath.startsWith(`${DRAFT_PATH_PLACEHOLDER}/materials/video/`)).toBe(true)
      expect(videoPath).not.toMatch(/^\/(tmp|app|Users|var|opt)\//)
    }

    // 1 video track (3 seamless segments) + 1 text track (2 dialogue subtitles)
    const videoTrack = draft.tracks.find((t) => t.type === 'video')
    const textTrack = draft.tracks.find((t) => t.type === 'text')
    expect(videoTrack?.segments).toHaveLength(3)
    expect(textTrack?.segments).toHaveLength(2)

    expect(videoTrack!.segments.map((s) => s.target_timerange)).toEqual([
      { start: 0, duration: 4_960_000 },
      { start: 4_960_000, duration: 5_120_000 },
      { start: 10_080_000, duration: 3_500_000 },
    ])

    // Every video segment's 4 extra_material_refs exist 1:1 in speeds / canvases / sound_channel_mappings / vocal_separations
    const speedIds = new Set(draft.materials.speeds.map((m) => String(m.id)))
    const canvasIds = new Set(draft.materials.canvases.map((m) => String(m.id)))
    const scmIds = new Set(draft.materials.sound_channel_mappings.map((m) => String(m.id)))
    const vocalIds = new Set(draft.materials.vocal_separations.map((m) => String(m.id)))

    for (const seg of videoTrack!.segments) {
      expect(seg.extra_material_refs).toHaveLength(4)
      const [speedId, canvasId, scmId, vocalId] = seg.extra_material_refs
      expect(speedIds.has(speedId)).toBe(true)
      expect(canvasIds.has(canvasId)).toBe(true)
      expect(scmIds.has(scmId)).toBe(true)
      expect(vocalIds.has(vocalId)).toBe(true)
    }

    // Subtitle track segments align to shot 1 and shot 3 and sit at y = -0.78
    const textById = new Map(draft.materials.texts.map((t) => [String(t.id), t]))
    expect(textTrack!.segments.map((s) => s.target_timerange)).toEqual([
      { start: 0, duration: 4_960_000 },
      { start: 10_080_000, duration: 3_500_000 },
    ])
    for (const seg of textTrack!.segments) {
      expect(seg.clip?.transform?.y).toBe(-0.78)
      const textMat = textById.get(seg.material_id)
      expect(textMat).toBeTruthy()
      const parsedContent = JSON.parse(String(textMat!.content)) as { text?: string }
      expect(parsedContent.text?.length).toBeGreaterThan(0)
    }
  })

  it('generates valid FCPXML v1.9 with relative paths and escaped XML entities', () => {
    const out = buildJianyingDraftFiles({
      title: '测试 & <工程>',
      clips: SAMPLE_CLIPS,
      width: 720,
      height: 1280,
      fps: 30,
    })

    expect(out.timelineFcpxml).toContain('<?xml version="1.0" encoding="UTF-8"?>')
    expect(out.timelineFcpxml).toContain('<fcpxml version="1.9">')
    expect(out.timelineFcpxml).toContain('</fcpxml>')
    // All 3 asset-clips present
    expect((out.timelineFcpxml.match(/<asset-clip\b/g) || []).length).toBe(3)
    // Relative file URLs
    expect(out.timelineFcpxml).toContain('src="file:./materials/video/')
    // Properly escaped XML entities
    expect(out.timelineFcpxml).toContain('&amp;')
    expect(out.timelineFcpxml).toContain('&lt;空镜&gt;')
    // 2 subtitle title nodes attached
    expect((out.timelineFcpxml.match(/<title\b/g) || []).length).toBe(2)
  })

  it('generates UTF-8 BOM SRT subtitles with exact millisecond timestamps', () => {
    const srt = buildWorkflowSubtitlesSrt(SAMPLE_CLIPS)
    expect(srt.startsWith('\uFEFF')).toBe(true)
    expect(srt).toContain('1\n00:00:00,000 --> 00:00:04,960\n暴雨夜里，谁在敲门？')
    expect(srt).toContain('2\n00:00:10,080 --> 00:00:13,580\n别回头，我一直在你身后！')
  })

  it('generates platform import scripts (Windows CRLF + chcp 65001, Mac JianyingPro/CapCut) and stable fingerprints', () => {
    const mac = buildMacImportCommand('测试工程')
    expect(mac).toContain('#!/bin/bash')
    expect(mac).toContain('JianyingPro/User Data/Projects/com.lveditor.draft')
    expect(mac).toContain('CapCut/User Data/Projects/com.lveditor.draft')

    const win = buildWindowsImportBat('测试工程')
    expect(win).toContain('chcp 65001')
    expect(win).toContain('\r\n')
    expect(win).toContain('xcopy ')
    expect(win).toContain('/E /I /Y')

    expect(sanitizeExportFileName('foo/bar:baz*?"<>|  ')).toBe('foo_bar_baz______')
    // ADM-017: strip shell/batch metacharacters and never interpolate user folder name into scripts
    expect(sanitizeExportFileName('a}$(id)`whoami`%PATH%!x!')).not.toMatch(/[$`(){}%!;]/)
    const evilMac = buildMacImportCommand('a}$(rm -rf /)')
    expect(evilMac).not.toContain('rm -rf')
    expect(evilMac).toContain('lanmiao_draft')
    const evilWin = buildWindowsImportBat('%COMSPEC% & calc.exe')
    expect(evilWin).not.toContain('calc.exe')
    expect(evilWin).toContain('disabledelayedexpansion')

    const baseClip: ReadyWorkflowExportClip = {
      orderIndex: 1,
      shotId: 'shot-1',
      shotIndex: 1,
      title: '开场',
      selectedTakeIndex: 0,
      takeIndex: 1,
      storageKey: 'videos/a.mp4',
      videoUrl: null,
      posterUrl: null,
      estimatedDurationSec: 5,
      dialogue: '你好',
      onscreenText: '',
      subtitleText: '你好',
      visualDescription: '',
      videoPrompt: 'prompt',
      shotType: '',
      cameraMovement: '',
      jianyingFileName: 'S01_开场.mp4',
      clipsZipFileName: '01_开场.mp4',
    }

    const fp1 = computeWorkflowExportFingerprint({ title: '作品A', kind: 'final_mp4', burnSubtitles: false, clips: [baseClip] })
    const fp2 = computeWorkflowExportFingerprint({ title: '作品A', kind: 'final_mp4', burnSubtitles: false, clips: [baseClip] })
    const fpSub = computeWorkflowExportFingerprint({ title: '作品A', kind: 'final_mp4', burnSubtitles: true, clips: [baseClip] })
    const fpTakeChanged = computeWorkflowExportFingerprint({
      title: '作品A',
      kind: 'final_mp4',
      burnSubtitles: false,
      clips: [{ ...baseClip, selectedTakeIndex: 1, storageKey: 'videos/b.mp4' }],
    })

    expect(fp1).toBe(fp2)
    expect(fp1).not.toBe(fpSub)
    expect(fp1).not.toBe(fpTakeChanged)
  })
})
