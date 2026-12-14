import { writeFile } from 'node:fs/promises'
import { describe, expect, it, vi } from 'vitest'
import {
  parseSceneCutTimestamps,
  parseSilenceMidpoints,
  planVideoSegments,
} from '@/lib/batch-workflow/long-video-slicer'
import {
  analyzeStorageVideoForStage1,
  applyCharacterAliasMap,
  deduplicateOverlapBeats,
  formatGlobalTimecode,
  offsetSegmentBeats,
} from '@/lib/batch-workflow/long-video-understanding'
import type {
  LongVideoAnalysisCheckpoint,
  LongVideoProgressSummary,
  LongVideoSegmentCheckpoint,
} from '@/lib/batch-workflow/types'
import {
  MAX_MULTIPART_PART_SIZE_BYTES,
  MAX_MULTIPART_VIDEO_BYTES,
  validateMultipartVideoInit,
} from '@/lib/frameos/material-multipart'

describe('long-video smart boundary slicer', () => {
  it('keeps videos <= 5 min as a single non-segmented pass', () => {
    const plan = planVideoSegments(295, [120, 240])
    expect(plan).toHaveLength(1)
    expect(plan[0]).toMatchObject({
      segmentIndex: 0,
      totalSegments: 1,
      startSec: 0,
      endSec: 295,
      coreStartSec: 0,
      coreEndSec: 295,
    })
  })

  it('splits a 60-minute video into 12 ~5min segments aligned to silence boundaries with 4s overlap', () => {
    // Place silence candidates near each 300s boundary (+7s offset)
    const silences = Array.from({ length: 11 }, (_, idx) => (idx + 1) * 300 + 7.5)
    const plans = planVideoSegments(3600, silences)

    expect(plans).toHaveLength(12)
    expect(plans[0].startSec).toBe(0)
    expect(plans[11].endSec).toBe(3600)

    for (let i = 0; i < plans.length - 1; i += 1) {
      const cur = plans[i]
      const next = plans[i + 1]
      // Internal boundary snapped to our silence candidate
      expect(cur.coreEndSec).toBeCloseTo((i + 1) * 300 + 7.5, 1)
      expect(next.coreStartSec).toBe(cur.coreEndSec)
      // Exact 4s overlap across every seam (cur ends +2s, next starts -2s)
      expect(cur.endSec - next.startSec).toBeCloseTo(4, 2)
    }
  })

  it('parses ffmpeg silencedetect and scene cut timestamps accurately', () => {
    const silenceStderr = [
      '[silencedetect @ 0x1] silence_start: 298.4',
      '[silencedetect @ 0x1] silence_end: 300.2 | silence_duration: 1.8',
      '[silencedetect @ 0x1] silence_start: 604.0',
      '[silencedetect @ 0x1] silence_end: 605.0 | silence_duration: 1.0',
    ].join('\n')
    expect(parseSilenceMidpoints(silenceStderr)).toEqual([299.3, 604.5])

    const sceneStderr = '[Parsed_showinfo_2] n:1 pts:1200 pts_time:14.25 pos:1234\n[Parsed_showinfo_2] n:2 pts_time:28.5'
    expect(parseSceneCutTimestamps(sceneStderr, 270)).toEqual([284.25, 298.5])
  })
})

describe('timecode backfill, overlap dedupe, and alias unification', () => {
  it('offsets relative beats onto global timeline including HH:MM:SS past 1 hour and avoids double-shifting', () => {
    expect(formatGlobalTimecode(3665)).toBe('01:01:05')

    const relativeShifted = offsetSegmentBeats(
      [
        { startSec: 10, endSec: 25, sceneHeading: '会议室', visualAction: '推门', dialogue: '开始吧' },
        { timecode: '01:00 - 01:20', sceneHeading: '走廊', visualAction: '离开', dialogue: '等等' },
      ],
      { segmentIndex: 2, startSec: 598, endSec: 902, durationSec: 304 },
      1800,
    )
    expect(relativeShifted[0].startSec).toBe(608)
    expect(relativeShifted[0].endSec).toBe(623)
    expect(relativeShifted[0].timecode).toBe('10:08 - 10:23')
    expect(relativeShifted[1].startSec).toBe(658)
    expect(relativeShifted[1].endSec).toBe(678)

    // Already-global timestamps returned by an LLM must NOT be shifted twice
    const alreadyGlobal = offsetSegmentBeats(
      [{ startSec: 605, endSec: 620, sceneHeading: '会议室', visualAction: '对话', dialogue: '你好' }],
      { segmentIndex: 2, startSec: 598, endSec: 902, durationSec: 304 },
      1800,
    )
    expect(alreadyGlobal[0].startSec).toBe(605)
    expect(alreadyGlobal[0].endSec).toBe(620)
  })

  it('deduplicates overlapping seam beats and unifies character aliases longest-first', () => {
    const seg0: LongVideoSegmentCheckpoint = {
      segmentIndex: 0,
      startSec: 0,
      endSec: 302,
      coreStartSec: 0,
      coreEndSec: 300,
      status: 'completed',
      beats: [
        { beatIndex: 1, startSec: 10, endSec: 25, timecode: '00:10 - 00:25', sceneHeading: '大厅', visualAction: '白衣男子走进来', dialogue: '白衣男子：你好' },
        { beatIndex: 2, startSec: 298, endSec: 301.5, timecode: '04:58 - 05:01', sceneHeading: '门口', visualAction: '白衣男子转身离开', dialogue: '我们明天再见吧' },
      ],
    }
    const seg1: LongVideoSegmentCheckpoint = {
      segmentIndex: 1,
      startSec: 298,
      endSec: 600,
      coreStartSec: 300,
      coreEndSec: 600,
      status: 'completed',
      beats: [
        // Overlapping duplicate across the 4s seam (richer version)
        { beatIndex: 1, startSec: 298.5, endSec: 302, timecode: '04:58 - 05:02', sceneHeading: '门口', visualAction: '白衣男子缓缓转身离开大门', dialogue: '陆沉：我们明天再见吧，记得带合同' },
        { beatIndex: 2, startSec: 320, endSec: 340, timecode: '05:20 - 05:40', sceneHeading: '车库', visualAction: '白衣上车', dialogue: '出发' },
      ],
    }

    const { beats } = deduplicateOverlapBeats([seg0, seg1])
    expect(beats).toHaveLength(3)
    expect(beats[1].dialogue).toContain('记得带合同')

    const canonicalized = applyCharacterAliasMap(beats, {
      白衣男子: '陆沉',
      白衣: '陆沉',
    })
    expect(canonicalized[0].visualAction).toBe('陆沉走进来')
    expect(canonicalized[0].dialogue).toBe('陆沉：你好')
    expect(canonicalized[2].visualAction).toBe('陆沉上车')
  })
})

describe('analyzeStorageVideoForStage1 dual-engine pipeline + DB checkpoint resume', () => {
  const createStubDeps = (overrides: {
    durationSec: number
    failSegmentOnce?: number
  }) => {
    const geminiCalls: number[] = []
    const doubaoCalls: number[] = []
    let failedOnce = false

    const makeSegmentJson = (segIdx: number) => ({
      title: `长剧第${segIdx + 1}段`,
      summary: `第${segIdx + 1}段核心冲突推进`,
      genre: '都市反转短剧',
      hookAnalysis: segIdx === 0 ? '开场3秒豪门退婚强冲突' : '',
      characters: [
        { name: segIdx === 0 ? '白衣男子' : '陆沉', role: '男主', traits: '冷静果决' },
        { name: '苏晚', role: '女主', traits: '清醒独立' },
      ],
      locations: [{ name: segIdx === 0 ? '宴会厅' : '总裁办公室', description: '现代奢华' }],
      props: [{ name: '退婚协议', description: '白色文件夹' }],
      beats: [
        {
          startSec: 5,
          endSec: 40,
          sceneHeading: segIdx === 0 ? '宴会厅' : '总裁办公室',
          visualAction: `${segIdx === 0 ? '白衣男子' : '陆沉'}递出文件`,
          dialogue: `第${segIdx + 1}段开场对白`,
        },
        {
          startSec: 260,
          endSec: 298,
          sceneHeading: '走廊',
          visualAction: '两人擦肩而过',
          dialogue: `第${segIdx + 1}段收尾对白`,
        },
      ],
    })

    return {
      geminiCalls,
      doubaoCalls,
      deps: {
        downloadObjectToFile: vi.fn(async (_key: string, destPath: string) => {
          await writeFile(destPath, Buffer.from('fake-video-stream'))
          return { sizeBytes: 1024 }
        }),
        probeLocalVideoMetadata: vi.fn(async () => ({
          durationSec: overrides.durationSec,
          width: 1080,
          height: 1920,
          sizeBytes: 1024,
          hasAudio: true,
        })),
        detectSmartBoundaryTimes: vi.fn(async () => [302, 608]),
        sliceAndCompressSegmentToFile: vi.fn(async (params) => {
          await writeFile(params.outFilePath, Buffer.from('fake-480p-1fps-clip'))
          return { filePath: params.outFilePath, sizeBytes: 4096, fps: 1 }
        }),
        analyzeSinglePassWithGemini: vi.fn(async (input) => {
          geminiCalls.push(0)
          const json = makeSegmentJson(0)
          return {
            fileId: '',
            model: 'openlux::gemini-3.8-flash',
            fps: 1.5,
            durationSeconds: input.knownDurationSeconds ?? 180,
            cutHints: [],
            text: JSON.stringify(json),
            json,
            usage: { inputTokens: 800, outputTokens: 300 },
            incomplete: false,
          }
        }),
        analyzeSinglePassWithDoubao: vi.fn(async (input) => {
          doubaoCalls.push(0)
          const json = makeSegmentJson(0)
          return {
            fileId: 'ark-single',
            model: 'doubao-seed-2-1-pro-260628',
            fps: 1,
            durationSeconds: input.knownDurationSeconds ?? 180,
            cutHints: [],
            text: JSON.stringify(json),
            json,
            usage: { inputTokens: 800, outputTokens: 300 },
            incomplete: false,
          }
        }),
        analyzeSegmentWithGemini: vi.fn(async (input) => {
          const match = input.fileName?.match(/_part(\d+)\.mp4$/)
          const segIdx = match ? Number(match[1]) - 1 : 0
          geminiCalls.push(segIdx)
          if (overrides.failSegmentOnce === segIdx && !failedOnce) {
            failedOnce = true
            throw new Error('HTTP_503 temporary upstream overload')
          }
          const json = makeSegmentJson(segIdx)
          return {
            fileId: '',
            model: 'openlux::gemini-3.8-flash',
            fps: 1,
            durationSeconds: input.knownDurationSeconds ?? 300,
            cutHints: [],
            text: JSON.stringify(json),
            json,
            usage: { inputTokens: 1000, outputTokens: 400 },
            incomplete: false,
          }
        }),
        analyzeSegmentWithDoubao: vi.fn(async (input) => {
          const match = input.fileName?.match(/_part(\d+)\.mp4$/)
          const segIdx = match ? Number(match[1]) - 1 : 0
          doubaoCalls.push(segIdx)
          const json = makeSegmentJson(segIdx)
          return {
            fileId: `ark-file-${segIdx}`,
            model: 'doubao-seed-2-1-pro-260628',
            fps: 1,
            durationSeconds: input.knownDurationSeconds ?? 300,
            cutHints: [],
            text: JSON.stringify(json),
            json,
            usage: { inputTokens: 1200, outputTokens: 500 },
            incomplete: false,
          }
        }),
      },
    }
  }

  it('routes short videos (<= 5 min) directly to single-pass without slicing or merge LLM', async () => {
    const { deps, geminiCalls } = createStubDeps({ durationSec: 180 })
    const mergeMock = vi.fn()

    const result = await analyzeStorageVideoForStage1({
      storageKey: 'videos/short.mp4',
      fileName: 'short.mp4',
      itemTitle: '短视频',
      workspaceOwnerId: 'user-1',
      projectId: 'proj-1',
      videoEngine: 'gemini-3.8-flash',
      systemPrompt: 'sys',
      userPrompt: 'usr',
      callMergeLlmJson: mergeMock,
      deps,
    })

    expect(result.mode).toBe('single_pass')
    expect(geminiCalls).toHaveLength(1)
    expect(deps.sliceAndCompressSegmentToFile).not.toHaveBeenCalled()
    expect(mergeMock).not.toHaveBeenCalled()
  })

  it('runs segmented 3-way pipeline on Gemini 3.8 Flash with checkpoint persistence and global character merge', async () => {
    const { deps, geminiCalls, doubaoCalls } = createStubDeps({ durationSec: 920 })
    const checkpoints: LongVideoAnalysisCheckpoint[] = []
    const progresses: LongVideoProgressSummary[] = []

    const result = await analyzeStorageVideoForStage1({
      storageKey: 'videos/long-drama.mp4',
      fileName: 'long-drama.mp4',
      itemTitle: '总裁退婚记',
      workspaceOwnerId: 'user-1',
      projectId: 'proj-1',
      videoEngine: 'gemini-3.8-flash',
      systemPrompt: 'sys',
      userPrompt: 'usr',
      onCheckpointUpdate: async (cp, prog) => {
        checkpoints.push(JSON.parse(JSON.stringify(cp)))
        progresses.push({ ...prog })
      },
      callMergeLlmJson: async () => ({
        modelKey: 'nori::nori-gpt',
        usage: { inputTokens: 800, outputTokens: 300 },
        json: {
          title: '总裁退婚记（全集）',
          summary: '陆沉与苏晚从退婚冲突走向逆袭合作。',
          genre: '都市反转短剧',
          hookAnalysis: '开场3秒豪门退婚强冲突',
          characterAliases: { 白衣男子: '陆沉' },
          characters: [
            { name: '陆沉', role: '男主', traits: '冷静果决' },
            { name: '苏晚', role: '女主', traits: '清醒独立' },
          ],
          locations: [
            { name: '宴会厅', description: '现代奢华' },
            { name: '总裁办公室', description: '落地窗全景' },
          ],
          props: [{ name: '退婚协议', description: '白色文件夹' }],
          duplicateBeatIndexes: [],
          chapters: [
            { chapterIndex: 1, title: '退婚风波', beatStartIndex: 1, beatEndIndex: 2, summary: '宴会厅退婚交锋' },
            { chapterIndex: 2, title: '职场交手', beatStartIndex: 3, beatEndIndex: 4, summary: '办公室暗流涌动' },
            { chapterIndex: 3, title: '真相逆转', beatStartIndex: 5, beatEndIndex: 6, summary: '最终反击定局' },
          ],
        },
      }),
      deps,
    })

    expect(result.mode).toBe('segmented')
    if (result.mode !== 'segmented') return
    expect(geminiCalls.sort()).toEqual([0, 1, 2])
    expect(doubaoCalls).toHaveLength(0)
    expect(checkpoints.length).toBeGreaterThanOrEqual(4)
    expect(progresses.some((p) => p.completedSegments === 3 && p.currentPhase === 'merging')).toBe(true)

    expect(result.artifact.title).toBe('总裁退婚记（全集）')
    expect(result.artifact.chapters).toHaveLength(3)
    expect(result.artifact.beats).toHaveLength(6)
    // Character alias canonicalized across beat 1!
    expect(result.artifact.beats[0].visualAction).toContain('陆沉')
    expect(result.artifact.beats[0].visualAction).not.toContain('白衣男子')
    expect(result.artifact.longVideoMeta).toMatchObject({
      segmented: true,
      videoEngine: 'gemini-3.8-flash',
      segmentCount: 3,
      resumedSegments: 0,
    })
    expect(result.usage).toEqual({ inputTokens: 3800, outputTokens: 1500 })
  })

  it('runs segmented pipeline on Doubao Seed 2.1 Pro and falls back gracefully if merge LLM fails', async () => {
    const { deps, geminiCalls, doubaoCalls } = createStubDeps({ durationSec: 920 })

    const result = await analyzeStorageVideoForStage1({
      storageKey: 'videos/long-doubao.mp4',
      fileName: 'long-doubao.mp4',
      itemTitle: '豆包长片',
      workspaceOwnerId: 'user-1',
      projectId: 'proj-1',
      videoEngine: 'doubao-seed-2-1-pro',
      systemPrompt: 'sys',
      userPrompt: 'usr',
      callMergeLlmJson: async () => {
        throw new Error('merge LLM temporarily unavailable')
      },
      deps,
    })

    expect(result.mode).toBe('segmented')
    if (result.mode !== 'segmented') return
    expect(doubaoCalls.sort()).toEqual([0, 1, 2])
    expect(geminiCalls).toHaveLength(0)
    expect(result.artifact.beats).toHaveLength(6)
    expect(result.artifact.chapters && result.artifact.chapters.length).toBeGreaterThanOrEqual(3)
    expect(result.artifact.longVideoMeta?.videoEngine).toBe('doubao-seed-2-1-pro')
  })

  it('resumes from DB checkpoint on retry without re-calling completed segments', async () => {
    const { deps, geminiCalls } = createStubDeps({ durationSec: 920, failSegmentOnce: 1 })
    let latestCheckpoint: LongVideoAnalysisCheckpoint | null = null

    await expect(
      analyzeStorageVideoForStage1({
        storageKey: 'videos/resume-test.mp4',
        fileName: 'resume-test.mp4',
        itemTitle: '断点续传测试',
        workspaceOwnerId: 'user-1',
        projectId: 'proj-1',
        videoEngine: 'gemini-3.8-flash',
        systemPrompt: 'sys',
        userPrompt: 'usr',
        onCheckpointUpdate: async (cp) => {
          latestCheckpoint = JSON.parse(JSON.stringify(cp))
        },
        callMergeLlmJson: async () => ({ modelKey: 'nori::nori-gpt', json: {} }),
        deps,
      }),
    ).rejects.toThrow(/第 2\/3 段解析失败.*已完成 2\/3 段并已保存断点/)

    expect(latestCheckpoint).not.toBeNull()
    expect(geminiCalls.sort()).toEqual([0, 1, 2])
    geminiCalls.length = 0

    // Retry with saved DB checkpoint: ONLY segment 1 should execute!
    const resumed = await analyzeStorageVideoForStage1({
      storageKey: 'videos/resume-test.mp4',
      fileName: 'resume-test.mp4',
      itemTitle: '断点续传测试',
      workspaceOwnerId: 'user-1',
      projectId: 'proj-1',
      videoEngine: 'gemini-3.8-flash',
      systemPrompt: 'sys',
      userPrompt: 'usr',
      existingCheckpoint: latestCheckpoint,
      callMergeLlmJson: async () => ({ modelKey: 'nori::nori-gpt', json: {} }),
      deps,
    })

    expect(resumed.mode).toBe('segmented')
    if (resumed.mode !== 'segmented') return
    expect(geminiCalls).toEqual([1])
    expect(resumed.artifact.longVideoMeta?.resumedSegments).toBe(2)
  })

  it('remaps chapter beat boundaries accurately when merge LLM drops seam duplicate beats', async () => {
    const { deps } = createStubDeps({ durationSec: 920 })

    const result = await analyzeStorageVideoForStage1({
      storageKey: 'videos/seam-chapter-remap.mp4',
      fileName: 'seam-chapter-remap.mp4',
      itemTitle: '接缝去重分章校准',
      workspaceOwnerId: 'user-1',
      projectId: 'proj-1',
      videoEngine: 'gemini-3.8-flash',
      systemPrompt: 'sys',
      userPrompt: 'usr',
      callMergeLlmJson: async () => ({
        modelKey: 'nori::nori-gpt',
        json: {
          title: '接缝去重分章校准',
          summary: '测试接缝去重后章节起止节拍不偏移。',
          // Pre-dedup has 6 beats (2 per segment); beat 2 & 3 are on the seg0/seg1 seam.
          duplicateBeatIndexes: [2],
          chapters: [
            { chapterIndex: 1, title: '第一章', beatStartIndex: 1, beatEndIndex: 2, summary: '第一段' },
            { chapterIndex: 2, title: '第二章', beatStartIndex: 3, beatEndIndex: 4, summary: '第二段' },
            { chapterIndex: 3, title: '第三章', beatStartIndex: 5, beatEndIndex: 6, summary: '第三段' },
          ],
        },
      }),
      deps,
    })

    expect(result.mode).toBe('segmented')
    if (result.mode !== 'segmented') return
    // Beat 2 was dropped -> 5 beats remain: old [1, 3, 4, 5, 6] => new [1, 2, 3, 4, 5].
    expect(result.artifact.beats).toHaveLength(5)
    expect(result.artifact.chapters).toMatchObject([
      { chapterIndex: 1, beatStartIndex: 1, beatEndIndex: 1 },
      { chapterIndex: 2, beatStartIndex: 2, beatEndIndex: 3 },
      { chapterIndex: 3, beatStartIndex: 4, beatEndIndex: 5 },
    ])
  })
})

describe('multipart video upload validation security', () => {
  it('accepts valid 2GB video and calculates exact adaptive 16MB part count', () => {
    const res = validateMultipartVideoInit({
      fileName: 'episode_60min.mp4',
      contentType: 'video/mp4',
      sizeBytes: MAX_MULTIPART_VIDEO_BYTES,
      title: '60分钟全集',
      projectId: 'proj-1',
    })
    expect(res.extension).toBe('mp4')
    expect(res.partSize).toBe(MAX_MULTIPART_PART_SIZE_BYTES)
    expect(res.partCount).toBe(128)
  })

  it('rejects oversized files, non-video extensions, and path traversal filenames', () => {
    expect(() => validateMultipartVideoInit({
      fileName: 'huge.mp4',
      sizeBytes: MAX_MULTIPART_VIDEO_BYTES + 1,
    })).toThrow(/2GB/)

    expect(() => validateMultipartVideoInit({
      fileName: 'payload.html',
      sizeBytes: 1024,
    })).toThrow(/仅支持/)

    expect(() => validateMultipartVideoInit({
      fileName: '../../etc/passwd.mp4',
      sizeBytes: 1024,
    })).toThrow(/非法路径字符/)
  })
})
