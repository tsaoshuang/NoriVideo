import { describe, expect, it } from 'vitest'
import {
  buildStage4ParallelChunkPrompts,
  buildStage4SingleStoryboardPrompts,
  buildStage4UpstreamUnits,
  compactStage4UnitPayload,
  describeSceneDurationGuidance,
  normalizeStage4Storyboard,
  partitionUpstreamUnitsForParallelStoryboard,
  remapChunkStoryboardShots,
  resolveEffectiveStage4MaxShotDuration,
  resolveSingleBeatDurationSec,
  resolveSkillAwareStage4MaxShotDuration,
  stitchParallelStoryboardShots,
  type Stage4UpstreamUnit,
} from '@/lib/batch-workflow/executor'
import {
  DEFAULT_WORKFLOW_MODEL_CONFIG,
  WORKFLOW_STAGES,
  type BatchItemDTO,
  type BatchStageState,
  type OriginalScriptArtifact,
  type OriginalScriptBeat,
  type RewrittenScriptArtifact,
  type WorkflowStage,
} from '@/lib/batch-workflow/types'
import { assertStoryboardCoverage, WORKFLOW_MAX_SHOTS } from '@/lib/batch-workflow/quality'

function makeUnits(count: number, durationEach = 15): Stage4UpstreamUnit[] {
  return Array.from({ length: count }, (_, idx) => ({
    unitIndex: idx + 1,
    durationSec: durationEach,
    label: `场景${idx + 1}`,
    payload: {
      sceneIndex: idx + 1,
      location: `场景${idx + 1}`,
      beat: '推进',
      visualAction: `第 ${idx + 1} 场动作`,
      dialogue: `第 ${idx + 1} 场台词`,
      onscreenText: '',
      highlightNote: '',
      durationSec: durationEach,
    },
  }))
}

describe('S4 long-form parallel storyboard chunking', () => {
  it('budgets continuous director clips from the actual 30–45 second preference',()=>{
    const units=makeUnits(6,5.5).map(u=>({...u,payload:{...u.payload,location:'实验室'},label:'实验室'}))
    const chunks=partitionUpstreamUnitsForParallelStoryboard({sourceKind:'scenes',units,maxShotDuration:45,preferredDurations:[30,33,45],preserveInputGroups:false})
    expect(chunks).toHaveLength(1)
    expect(chunks[0].targetSec).toBe(33)
    expect(chunks[0].recommendedMinShots).toBe(1)
    expect(chunks[0].recommendedMaxShots).toBe(1)
    expect(chunks[0].units).toHaveLength(6)
  })
  it('partitions a 51-scene (765s) drama into <=8 duration-balanced chunks covering scenes 1..51 in 1 parallel wave', () => {
    const units = makeUnits(51, 15)
    const chunks = partitionUpstreamUnitsForParallelStoryboard({
      sourceKind: 'scenes',
      units,
      maxShotDuration: 15,
    })

    // 765s partitions into 7–8 duration-balanced chunks running in 1 parallel wave at concurrency 8
    expect(chunks.length).toBeGreaterThanOrEqual(7)
    expect(chunks.length).toBeLessThanOrEqual(8)
    expect(chunks[0].startUnitIndex).toBe(1)
    expect(chunks[chunks.length - 1].endUnitIndex).toBe(51)
    const coveredIndices = chunks.flatMap((c) => c.units.map((u) => u.unitIndex))
    expect(coveredIndices).toEqual(Array.from({ length: 51 }, (_, i) => i + 1))

    // Every chunk is balanced (no 1-scene tail stub) and budgets 10–15s multi-cut clips
    for (const chunk of chunks) {
      expect(chunk.units.length).toBeGreaterThanOrEqual(5)
      expect(chunk.units.length).toBeLessThanOrEqual(9)
      expect(chunk.recommendedMinShots).toBeGreaterThanOrEqual(5)
      expect(chunk.recommendedMaxShots).toBeGreaterThanOrEqual(chunk.recommendedMinShots)
      expect(chunk.recommendedMaxShots).toBeLessThanOrEqual(12)
    }

    // Combined upper budget stays scene-coherent (~55–78 clips instead of 120–140+ fragments)
    const totalMinShots = chunks.reduce((sum, c) => sum + c.recommendedMinShots, 0)
    const totalMaxShots = chunks.reduce((sum, c) => sum + c.recommendedMaxShots, 0)
    expect(totalMinShots).toBeLessThanOrEqual(55)
    expect(totalMaxShots).toBeLessThanOrEqual(82)
    expect(totalMaxShots).toBeLessThanOrEqual(WORKFLOW_MAX_SHOTS)
  })

  it('groups real Yam Stick 51-row (11 locations, 794s) micro-rows by scene location and merges 3–6s beats into 10–15s clip budgets', () => {
    // Mirrors production 《山药棒》 S2 structure: 51 micro-rows across 7 major narrative scene blocks (794s total)
    const yamSpec: Array<[string, number[]]> = [
      ['海上风浪区', [5, 4, 5, 4]],                         // #1–#4 (18s)
      ['豪华游艇甲板', [6, 5, 6, 8, 5]],                    // #5–#9 (30s)
      ['海上小木船', [3, 8, 7, 3, 12]],                     // #10–#14 (33s) -> opening 14 micro-rows = 81s!
      ['顾氏集团总裁办公室', [14, 15, 13, 15, 14, 14]],     // #15–#20 (85s)
      ['顾母专车后座', [14, 14, 14]],                       // #21–#23 (42s)
      ['知夏本草食养坊', [12, 10, 12, 10]],                 // #24–#27 (44s)
      ['知夏本草食养坊后厨办公室', [11, 10]],                // #28–#29 (21s)
      ['知夏本草食养坊门口', [11]],                         // #30 (11s)
      ['顾家别墅客厅', [12, 14, 13, 13, 12, 14]],           // #31–#36 (78s)
      ['君悦大酒店推介会现场', [30, 63, 32, 35, 34, 30, 32]], // #37–#43 (256s oversized scene split cleanly)
      ['酒店走廊', [22, 24, 20, 22, 24, 22, 22, 22]],       // #44–#51 (178s)
    ]
    let seq = 0
    const yamUnits: Stage4UpstreamUnit[] = []
    for (const [location, durations] of yamSpec) {
      for (const durationSec of durations) {
        seq += 1
        yamUnits.push({
          unitIndex: seq,
          durationSec,
          label: location,
          payload: { sceneIndex: seq, location, beat: '推进', visualAction: `${location}动作`, dialogue: '', durationSec },
        })
      }
    }
    expect(yamUnits).toHaveLength(51)

    const chunks = partitionUpstreamUnitsForParallelStoryboard({
      sourceKind: 'scenes',
      units: yamUnits,
      maxShotDuration: 15,
    })

    // Runs in 1 single parallel wave (<= 8 chunks) covering all 51 rows
    expect(chunks.length).toBeGreaterThanOrEqual(6)
    expect(chunks.length).toBeLessThanOrEqual(8)
    expect(chunks.flatMap((c) => c.units.map((u) => u.unitIndex))).toEqual(Array.from({ length: 51 }, (_, i) => i + 1))

    // Opening chunk containing the 14 micro-rows (#1–#14, 81s) MUST budget ~5–9 merged clips, NOT 14+!
    expect(chunks[0].units.length).toBeGreaterThanOrEqual(14)
    expect(chunks[0].recommendedMinShots).toBeLessThanOrEqual(7)
    expect(chunks[0].recommendedMaxShots).toBeLessThanOrEqual(10)
    expect(chunks[0].label).toContain('海上风浪区')

    // Total story budget stays strictly scene-based (~50–82 clips at 15s cap for 794s, NEVER 120+)
    const totalMin = chunks.reduce((s, c) => s + c.recommendedMinShots, 0)
    const totalMax = chunks.reduce((s, c) => s + c.recommendedMaxShots, 0)
    expect(totalMin).toBeGreaterThanOrEqual(45)
    expect(totalMin).toBeLessThanOrEqual(58)
    expect(totalMax).toBeLessThanOrEqual(84)

    // Scaling with explicit maxShotDurationSec (10s / 15s / 20s / 30s for Seedance 2.5 & Wan 3.0)
    const totalMaxAt = (cap: number) =>
      partitionUpstreamUnitsForParallelStoryboard({ sourceKind: 'scenes', units: yamUnits, maxShotDuration: cap })
        .reduce((s, c) => s + c.recommendedMaxShots, 0)
    const max30 = totalMaxAt(30)
    const max20 = totalMaxAt(20)
    const max15 = totalMaxAt(15)
    const max10 = totalMaxAt(10)
    expect(max30).toBeLessThanOrEqual(46)
    expect(max30).toBeLessThan(max20)
    expect(max20).toBeLessThan(max15)
    expect(max15).toBeLessThan(max10)
  })

  it('resolves effective maxShotDuration defaulting to 15s (bounded by model range) while honoring user caps within model ceiling', () => {
    const caps30 = { durationRange: { min: 4, max: 30, allowed: [4, 6, 8, 10, 12, 15, 20, 25, 30] } }
    const caps15 = { durationRange: { min: 4, max: 15, allowed: [4, 6, 8, 10, 12, 15] } }
    const caps10 = { durationRange: { min: 4, max: 10, allowed: [4, 5, 8, 10] } }

    // Defaults to 15s (or modelMax when modelMax < 15) when unset / cleared
    expect(resolveEffectiveStage4MaxShotDuration(caps30, {})).toBe(15)
    expect(resolveEffectiveStage4MaxShotDuration(caps30, { maxShotDurationSec: null })).toBe(15)
    expect(resolveEffectiveStage4MaxShotDuration(caps15, {})).toBe(15)
    expect(resolveEffectiveStage4MaxShotDuration(caps10, {})).toBe(10)
    // Honors user-configured ceiling when <= modelMax (including 20s / 30s), and strictly clamps > modelMax or < modelMin
    expect(resolveEffectiveStage4MaxShotDuration(caps30, { maxShotDurationSec: 15 })).toBe(15)
    expect(resolveEffectiveStage4MaxShotDuration(caps30, { maxShotDurationSec: 20 })).toBe(20)
    expect(resolveEffectiveStage4MaxShotDuration(caps30, { maxShotDurationSec: 30 })).toBe(30)
    expect(resolveEffectiveStage4MaxShotDuration(caps30, { maxShotDurationSec: 45 })).toBe(30)
    expect(resolveEffectiveStage4MaxShotDuration(caps30, { maxShotDurationSec: 2 })).toBe(4)
    expect(resolveEffectiveStage4MaxShotDuration(caps15, { maxShotDurationSec: 30 })).toBe(15)
    expect(resolveEffectiveStage4MaxShotDuration(caps10, { maxShotDurationSec: 15 })).toBe(10)

    // Guidance scales consistently with model duration ceiling
    expect(describeSceneDurationGuidance(30).preferredRange).toBe('16–30 秒')
    expect(describeSceneDurationGuidance(20).preferredRange).toBe('12–20 秒')
    expect(describeSceneDurationGuidance(15).preferredRange).toBe('10–15 秒')
    expect(describeSceneDurationGuidance(10).preferredRange).toBe('7–10 秒')
  })

  it('remaps local 1..K sceneIndex and sceneEndIndex back to global chunk indices and preserves global indices', () => {
    const units = makeUnits(51, 15)
    const chunk = partitionUpstreamUnitsForParallelStoryboard({
      sourceKind: 'scenes',
      units,
      maxShotDuration: 15,
    })[3]

    // Case 1: LLM restarted sceneIndex/sceneEndIndex locally at 1..K
    const localRaw = [
      { shotId: 's1', sceneIndex: 1, sceneEndIndex: 2, videoPrompt: 'a', durationSec: 14 },
      { shotId: 's2', sceneIndex: 3, sceneEndIndex: 4, videoPrompt: 'b', durationSec: 13 },
      { shotId: 's3', sceneIndex: chunk.units.length, videoPrompt: 'c', durationSec: 12 },
    ]
    const remappedLocal = remapChunkStoryboardShots(localRaw, chunk)
    expect(remappedLocal.map((s) => s.sceneIndex)).toEqual([
      chunk.units[0].unitIndex,
      chunk.units[2].unitIndex,
      chunk.units[chunk.units.length - 1].unitIndex,
    ])
    expect(remappedLocal.map((s) => s.sceneEndIndex)).toEqual([
      chunk.units[1].unitIndex,
      chunk.units[3].unitIndex,
      undefined,
    ])

    // Case 2: LLM already used global sceneIndex/sceneEndIndex values
    const globalRaw = [
      { shotId: 's1', sceneIndex: chunk.startUnitIndex, sceneEndIndex: chunk.startUnitIndex + 1, videoPrompt: 'a', durationSec: 14 },
      { shotId: 's2', sceneIndex: chunk.endUnitIndex, videoPrompt: 'b', durationSec: 12 },
    ]
    const preservedGlobal = remapChunkStoryboardShots(globalRaw, chunk)
    expect(preservedGlobal.map((s) => s.sceneIndex)).toEqual([chunk.startUnitIndex, chunk.endUnitIndex])
    expect(preservedGlobal.map((s) => s.sceneEndIndex)).toEqual([chunk.startUnitIndex + 1, undefined])
  })

  it('includes sceneIndex in compact S1 beats payloads and recovers when LLM copies sceneHeading numbers like 场景2/场景3', () => {
    const beatUnits: Stage4UpstreamUnit[] = [7, 8, 9, 10, 11].map((beatIndex) => ({
      unitIndex: beatIndex,
      durationSec: 16,
      label: `节拍#${beatIndex}`,
      payload: {
        beatIndex,
        sceneHeading: beatIndex === 7 ? '场景2：办公室' : '场景3：店铺门口',
        visualAction: `节拍 ${beatIndex} 动作`,
        dialogue: '',
        durationSec: 16,
      },
    }))

    const compacted = compactStage4UnitPayload(beatUnits[0])
    expect(compacted.sceneIndex).toBe(7)
    expect(compacted.beatIndex).toBe(7)
    expect(compacted.sceneHeading).toBe('场景2：办公室')

    const beatChunk = {
      units: beatUnits,
      startUnitIndex: 7,
      endUnitIndex: 11,
    }
    const headingNumberedShots = [
      { shotId: 'shot_1', sceneIndex: 2, sceneEndIndex: 3, videoPrompt: 'p1', durationSec: 15 },
      { shotId: 'shot_2', sceneIndex: 3, sceneEndIndex: 3, videoPrompt: 'p2', durationSec: 15 },
    ]
    const recovered = remapChunkStoryboardShots(headingNumberedShots, beatChunk)
    expect(recovered.map((s) => ({ start: s.sceneIndex, end: s.sceneEndIndex }))).toEqual([
      { start: 7, end: 8 },
      { start: 9, end: 11 },
    ])
    expect(() =>
      assertStoryboardCoverage({
        shots: recovered,
        expectedUnitIndices: [7, 8, 9, 10, 11],
        truncated: false,
        contextLabel: '节拍 #7-#11',
      }),
    ).not.toThrow()

    // Truncated local 1-based outputs (starting at 1 and stopping early at 3) still fail coverage
    const truncatedLocal = remapChunkStoryboardShots(
      [
        { shotId: 'shot_1', sceneIndex: 1, videoPrompt: 'p1', durationSec: 10 },
        { shotId: 'shot_2', sceneIndex: 2, videoPrompt: 'p2', durationSec: 10 },
        { shotId: 'shot_3', sceneIndex: 3, videoPrompt: 'p3', durationSec: 10 },
      ],
      beatChunk,
    )
    expect(truncatedLocal.map((s) => s.sceneIndex)).toEqual([7, 8, 9])
    expect(() =>
      assertStoryboardCoverage({
        shots: truncatedLocal,
        expectedUnitIndices: [7, 8, 9, 10, 11],
        truncated: false,
        contextLabel: '节拍 #7-#11',
      }),
    ).toThrow(/未覆盖到末尾场次/)
  })

  it('stitches parallel chunk shot lists in strict order with unique monotonic shotId and shotIndex', () => {
    const chunkA = [
      { shotId: 'shot_1', shotIndex: 1, sceneIndex: 1, videoPrompt: 'p1' },
      { shotId: 'shot_2', shotIndex: 2, sceneIndex: 2, videoPrompt: 'p2' },
    ]
    const chunkB = [
      { shotId: 'shot_1', shotIndex: 1, sceneIndex: 7, videoPrompt: 'p3' },
      { shotId: 'shot_2', shotIndex: 2, sceneIndex: 8, videoPrompt: 'p4' },
    ]

    const stitched = stitchParallelStoryboardShots([chunkA, chunkB])
    expect(stitched.map((s) => s.shotIndex)).toEqual([1, 2, 3, 4])
    expect(stitched.map((s) => s.shotId)).toEqual(['shot_1', 'shot_2', 'shot_3', 'shot_4'])
    expect(stitched.map((s) => s.sceneIndex)).toEqual([1, 2, 7, 8])
    expect(()=>stitchParallelStoryboardShots([Array.from({length:WORKFLOW_MAX_SHOTS+1},()=>chunkA[0])])).toThrow('未截断')
  })
})

describe('assertStoryboardCoverage truncation & tail coverage guard', () => {
  it('rejects a 51-scene storyboard truncated at scene 19 (32 shots), matching the production Yam Stick failure', () => {
    const expected51 = Array.from({ length: 51 }, (_, i) => i + 1)
    const truncated32Shots = Array.from({ length: 32 }, (_, i) => ({
      sceneIndex: Math.min(19, Math.floor((i * 19) / 32) + 1),
      durationSec: 5,
    }))

    expect(() =>
      assertStoryboardCoverage({
        shots: truncated32Shots,
        expectedUnitIndices: expected51,
        truncated: true,
      }),
    ).toThrow(/触及 token 上限被截断/)

    // Even when gateway did not report finish_reason=length, missing scenes 20..51 must still throw!
    expect(() =>
      assertStoryboardCoverage({
        shots: truncated32Shots,
        expectedUnitIndices: expected51,
        truncated: false,
      }),
    ).toThrow(/未覆盖完整故事/)
  })

  it('passes when all 51 scenes are covered through the ending without truncation', () => {
    const expected51 = Array.from({ length: 51 }, (_, i) => i + 1)
    const full102Shots = Array.from({ length: 102 }, (_, i) => ({
      sceneIndex: Math.floor(i / 2) + 1,
      durationSec: 7,
    }))

    expect(() =>
      assertStoryboardCoverage({
        shots: full102Shots,
        expectedUnitIndices: expected51,
        truncated: false,
      }),
    ).not.toThrow()
  })

  it('passes when short micro-rows are legitimately merged into fewer 10–15s multi-cut clips using sceneIndex + sceneEndIndex', () => {
    // 14 micro-rows (#1–#14, 81s) merged into 6 scene-coherent 12–15s multi-cut clips
    const opening14 = Array.from({ length: 14 }, (_, i) => i + 1)
    const merged6Clips = [
      { sceneIndex: 1, sceneEndIndex: 3, durationSec: 14 },
      { sceneIndex: 4, sceneEndIndex: 5, durationSec: 12 },
      { sceneIndex: 6, sceneEndIndex: 8, durationSec: 15 },
      { sceneIndex: 9, sceneEndIndex: 10, durationSec: 13 },
      { sceneIndex: 11, sceneEndIndex: 12, durationSec: 15 },
      { sceneIndex: 13, sceneEndIndex: 14, durationSec: 12 },
    ]
    expect(() =>
      assertStoryboardCoverage({
        shots: merged6Clips,
        expectedUnitIndices: opening14,
        truncated: false,
        contextLabel: '海上风浪区 · 场次 #1-#14',
      }),
    ).not.toThrow()
  })

  it('rejects a small 5-scene chunk when truncated or missing the final scene with fewer shots than scenes', () => {
    const chunkUnits = [19, 20, 21, 22, 23]
    const incomplete = [
      { sceneIndex: 19, durationSec: 5 },
      { sceneIndex: 20, durationSec: 5 },
      { sceneIndex: 21, durationSec: 5 },
    ]

    expect(() =>
      assertStoryboardCoverage({
        shots: incomplete,
        expectedUnitIndices: chunkUnits,
        truncated: false,
        contextLabel: '场次 #19-#23',
      }),
    ).toThrow(/未覆盖到末尾场次/)

    expect(() =>
      assertStoryboardCoverage({
        shots: incomplete,
        expectedUnitIndices: chunkUnits,
        truncated: true,
        contextLabel: '场次 #19-#23',
      }),
    ).toThrow(/触及 token 上限被截断/)
  })

  it('honors Skill enforceMaxShotDurationSec guardrail only when explicit stageParams cap is unset', () => {
    const caps30 = { durationRange: { min: 2, max: 30, allowed: [4, 5, 6, 8, 10, 12, 15, 20, 30] } }
    const wanSkill = {
      qcRules: { maxShotDurationSec: 12 },
      modelPreferences: { defaultStageParams: { enforceMaxShotDurationSec: true, maxShotDurationSec: 12 } },
    }
    const nonEnforcedSkill = {
      qcRules: { maxShotDurationSec: 8 },
      modelPreferences: { defaultStageParams: { maxShotDurationSec: 8 } },
    }

    expect(resolveSkillAwareStage4MaxShotDuration(caps30, {}, wanSkill)).toBe(12)
    expect(resolveSkillAwareStage4MaxShotDuration(caps30, { maxShotDurationSec: 20 }, wanSkill)).toBe(20)
    expect(resolveSkillAwareStage4MaxShotDuration(caps30, { maxShotDurationSec: 30 }, nonEnforcedSkill)).toBe(30)
    expect(resolveSkillAwareStage4MaxShotDuration(caps30, {}, nonEnforcedSkill)).toBe(15)
  })

  it('normalizeStage4Storyboard defaults effectiveMaxDur to 15s (bounded by model range) when maxShotDuration is unset, while honoring explicit 30s', () => {
    const dummyItem: BatchItemDTO = {
      id: 'item-norm-1',
      batchRunId: 'run-norm-1',
      revision: 1,
      index: 0,
      title: '测试分镜规范化',
      inputPayload: { sourceType: 'pasted_script' },
      currentStage: 'storyboard',
      status: 'running',
      stageStates: Object.fromEntries(WORKFLOW_STAGES.map((s) => [s, { status: 'pending', skillSlug: '' }])) as Record<WorkflowStage, BatchStageState>,
      stageOutputs: {},
      errorMessage: null,
      hasPendingAsyncTasks: false,
      createdAt: '2026-12-07T00:00:00.000Z',
      updatedAt: '2026-12-07T00:00:00.000Z',
    }
    const baseCaps30 = {
      supportsFirstLastFrame: true,
      supportsFirstFrame: true,
      supportsAdaptiveAspectRatio: false,
      aspectRatioOptions: ['9:16', '16:9'],
      durationRange: { min: 4, max: 30, allowed: [4, 5, 6, 8, 10, 12, 15, 20, 25, 30] },
      resolutionOptions: ['480p', '720p'],
      supportsGenerateAudio: true,
      maxImages: 4,
      maxVideos: 1,
      maxAudios: 1,
    }
    const raw25 = {
      aspectRatio: '9:16',
      pacingStyle: '标准',
      shots: [{ shotId: 'shot_1', shotIndex: 1, sceneIndex: 1, title: '长镜头', durationSec: 25, videoPrompt: '动作演示' }],
    }

    // Unset maxShotDuration on 30s model -> caps at 15s default!
    const defaultNorm = normalizeStage4Storyboard({
      raw: raw25,
      item: dummyItem,
      modelConfig: DEFAULT_WORKFLOW_MODEL_CONFIG,
      videoModelKey: 'topenrouter::doubao-seedance-2-5-260628',
      videoCaps: baseCaps30,
    })
    expect(defaultNorm.allowedDurationRange).toEqual({ min: 4, max: 15 })
    expect(defaultNorm.shots[0].durationSec).toBe(15)

    // Explicit maxShotDuration: 30 -> honors 30s!
    const explicit30Norm = normalizeStage4Storyboard({
      raw: raw25,
      item: dummyItem,
      modelConfig: DEFAULT_WORKFLOW_MODEL_CONFIG,
      videoModelKey: 'topenrouter::doubao-seedance-2-5-260628',
      videoCaps: baseCaps30,
      maxShotDuration: 30,
    })
    expect(explicit30Norm.allowedDurationRange).toEqual({ min: 4, max: 30 })
    expect(explicit30Norm.shots[0].durationSec).toBe(25)

    // Unset maxShotDuration on 10s model -> bounded by modelMax (10s)
    const model10Norm = normalizeStage4Storyboard({
      raw: raw25,
      item: dummyItem,
      modelConfig: DEFAULT_WORKFLOW_MODEL_CONFIG,
      videoModelKey: 'short-model',
      videoCaps: {
        ...baseCaps30,
        durationRange: { min: 4, max: 10, allowed: [4, 5, 8, 10] },
      },
    })
    expect(model10Norm.allowedDurationRange).toEqual({ min: 4, max: 10 })
    expect(model10Norm.shots[0].durationSec).toBe(10)
  })
})

describe('S4 duration budget conservation and S1 beat duration resolution (no 10s inflation)', () => {
  it('resolveSingleBeatDurationSec preserves 2–7s beats from timestamps or dialogue/action without 10s clamping', () => {
    const timedShort: OriginalScriptBeat = {
      beatIndex: 1,
      startSec: 12,
      endSec: 16,
      sceneHeading: '客厅',
      visualAction: '林莉倒咖啡',
      dialogue: '',
    }
    expect(resolveSingleBeatDurationSec(timedShort)).toBe(4)

    const timedTiny: OriginalScriptBeat = {
      beatIndex: 2,
      startSec: 20,
      endSec: 21,
      sceneHeading: '门外',
      visualAction: '推门',
      dialogue: '',
    }
    expect(resolveSingleBeatDurationSec(timedTiny)).toBe(2)

    // No explicit timestamps: ~22-char dialogue -> 4s (not 10s!)
    const dialogueShort: OriginalScriptBeat = {
      beatIndex: 3,
      sceneHeading: '茶水间',
      visualAction: '苏晚抬头看向对方',
      dialogue: '苏晚：你确定今天能赶回来？',
    }
    expect(resolveSingleBeatDurationSec(dialogueShort)).toBe(3)

    // 30-char dialogue -> Math.round(30 / 5.5) = 5s (not 10s!)
    const dialogueMed: OriginalScriptBeat = {
      beatIndex: 4,
      sceneHeading: '茶水间',
      visualAction: '林莉转身冷笑',
      dialogue: '林莉：三分钟后见大客户，你的衬衫已经彻底废掉了，看你怎么办！',
    }
    expect(resolveSingleBeatDurationSec(dialogueMed)).toBe(5)

    // Untimed 35 short beats without s1.estimatedDurationSec stay around ~105-175s, NOT 350s!
    const untimedBeats: OriginalScriptBeat[] = Array.from({ length: 35 }, (_, idx) => ({
      beatIndex: idx + 1,
      sceneHeading: `场景${Math.floor(idx / 5) + 1}`,
      visualAction: `动作${idx + 1}`,
      dialogue: '小满：快把文件拿过来！',
    }))
    const untimedBuilt = buildStage4UpstreamUnits({
      s1: {
        sourceMode: 'pasted_script',
        title: '无时间戳短拍',
        summary: '梗概',
        estimatedDurationSec: 0,
        characters: [],
        locations: [],
        props: [],
        beats: untimedBeats,
        fullScriptText: '正文',
      },
      s2: null,
    })
    expect(untimedBuilt.upstreamDurationSec).toBe(105)
    expect(untimedBuilt.upstreamUnits.every((u) => u.durationSec === 3)).toBe(true)

    const silentShort: OriginalScriptBeat = {
      beatIndex: 5,
      sceneHeading: '走廊',
      visualAction: '人物快步走过长廊',
      dialogue: '',
    }
    expect(resolveSingleBeatDurationSec(silentShort)).toBe(3)
  })

  it('preserves actual ~192s (35 beats) and ~745s (133 beats) totals when S2 is skipped instead of clamping beats to 10s', () => {
    const makeBeats = (count: number, durationsPattern: number[]): OriginalScriptArtifact => {
      let cursor = 0
      const beats: OriginalScriptBeat[] = Array.from({ length: count }, (_, idx) => {
        const dur = durationsPattern[idx % durationsPattern.length]
        const startSec = cursor
        const endSec = cursor + dur
        cursor = endSec
        return {
          beatIndex: idx + 1,
          startSec,
          endSec,
          sceneHeading: `场景${Math.floor(idx / 5) + 1}`,
          visualAction: `动作${idx + 1}`,
          dialogue: `小满：第${idx + 1}句短台词`,
        }
      })
      return {
        sourceMode: 'pasted_script',
        title: '短拍测试剧',
        summary: '梗概',
        estimatedDurationSec: cursor,
        characters: [],
        locations: [],
        props: [],
        beats,
        fullScriptText: '正文',
      }
    }

    // 35 beats of 3–7s totaling 192s (previously inflated to 352s!)
    const s1Short = makeBeats(35, [3, 5, 6, 7, 6, 5, 6, 6])
    // Adjust last beat so exact sum is 192s
    const delta35 = 192 - s1Short.estimatedDurationSec
    s1Short.beats[34].endSec = (s1Short.beats[34].endSec || 0) + delta35
    s1Short.estimatedDurationSec = 192

    const built35 = buildStage4UpstreamUnits({ s1: s1Short, s2: null })
    expect(built35.upstreamSourceKind).toBe('beats')
    expect(built35.upstreamDurationSec).toBe(192)
    expect(built35.upstreamUnits.reduce((s, u) => s + u.durationSec, 0)).toBe(192)

    const chunks35 = partitionUpstreamUnitsForParallelStoryboard({
      sourceKind: built35.upstreamSourceKind,
      units: built35.upstreamUnits,
      maxShotDuration: 15,
    })
    const totalTarget35 = chunks35.reduce((s, c) => s + c.targetSec, 0)
    expect(totalTarget35).toBe(192)
    const maxShots35 = chunks35.reduce((s, c) => s + c.recommendedMaxShots, 0)
    expect(maxShots35).toBeLessThanOrEqual(24)

    // 133 beats averaging ~5.6s totaling 745s (previously inflated to ~1330s / 105+ shots!)
    const s1Long = makeBeats(133, [5, 6, 5, 6, 6])
    const delta133 = 745 - s1Long.estimatedDurationSec
    s1Long.beats[132].endSec = (s1Long.beats[132].endSec || 0) + delta133
    s1Long.estimatedDurationSec = 745

    const built133 = buildStage4UpstreamUnits({ s1: s1Long, s2: null })
    expect(built133.upstreamDurationSec).toBe(745)
    const chunks133 = partitionUpstreamUnitsForParallelStoryboard({
      sourceKind: built133.upstreamSourceKind,
      units: built133.upstreamUnits,
      maxShotDuration: 15,
    })
    expect(chunks133.reduce((s, c) => s + c.targetSec, 0)).toBe(745)
    expect(chunks133.reduce((s, c) => s + c.recommendedMaxShots, 0)).toBeLessThanOrEqual(82)
  })

  it('rescales S4 upstream unit durations and chunk targetSec when user edits s1.estimatedDurationSec or s2.estimatedDurationSec', () => {
    const beats: OriginalScriptBeat[] = Array.from({ length: 20 }, (_, idx) => ({
      beatIndex: idx + 1,
      startSec: idx * 6,
      endSec: (idx + 1) * 6,
      sceneHeading: `场景${Math.floor(idx / 5) + 1}`,
      visualAction: `动作${idx + 1}`,
      dialogue: `台词${idx + 1}`,
    }))
    // Raw beats sum to 120s, user edits S1 estimatedDurationSec down to 80s (and skips S2)
    const s1EditedDown: OriginalScriptArtifact = {
      sourceMode: 'pasted_script',
      title: '用户调短时长',
      summary: '梗概',
      estimatedDurationSec: 80,
      characters: [],
      locations: [],
      props: [],
      beats,
      fullScriptText: '正文',
    }
    const downBuilt = buildStage4UpstreamUnits({ s1: s1EditedDown, s2: null })
    expect(downBuilt.upstreamDurationSec).toBe(80)
    expect(downBuilt.upstreamUnits.every((u) => u.durationSec >= 2)).toBe(true)
    expect(downBuilt.upstreamUnits.reduce((s, u) => s + u.durationSec, 0)).toBe(80)
    // Compact payload forwards rescaled durationSec
    expect(compactStage4UnitPayload(downBuilt.upstreamUnits[0]).durationSec).toBe(4)

    const downChunks = partitionUpstreamUnitsForParallelStoryboard({
      sourceKind: 'beats',
      units: downBuilt.upstreamUnits,
      maxShotDuration: 15,
    })
    expect(downChunks.reduce((s, c) => s + c.targetSec, 0)).toBe(80)

    // Extreme shrink below 2s * count still honors >= 2s floor per unit
    const s1ExtremeShrink: OriginalScriptArtifact = { ...s1EditedDown, estimatedDurationSec: 25 }
    const extremeBuilt = buildStage4UpstreamUnits({ s1: s1ExtremeShrink, s2: null })
    expect(extremeBuilt.upstreamUnits.every((u) => u.durationSec >= 2)).toBe(true)
    expect(extremeBuilt.upstreamUnits.reduce((s, u) => s + u.durationSec, 0)).toBe(40)

    // Edited S2 estimatedDurationSec rescales S2 scenes cleanly as well
    const s2Edited: RewrittenScriptArtifact = {
      title: '洗稿调时长',
      styleTag: '爽文',
      rewriteSummary: '摘要',
      changeHighlights: [],
      hookLine3s: '开场',
      estimatedDurationSec: 150,
      conflictArc: { hook: 'h', escalation: 'e', twistOrReveal: 't', climaxOrDemo: 'c', ctaOrEnding: 'end' },
      characters: [],
      scenes: Array.from({ length: 12 }, (_, idx) => ({
        sceneIndex: idx + 1,
        location: `场景${idx + 1}`,
        beat: '推进',
        visualAction: '动作',
        dialogue: '台词',
        durationSec: 20, // raw sum = 240s, edited total = 150s
      })),
      fullScriptText: '全文',
    }
    const s2Built = buildStage4UpstreamUnits({ s1: s1EditedDown, s2: s2Edited })
    expect(s2Built.upstreamSourceKind).toBe('scenes')
    expect(s2Built.upstreamDurationSec).toBe(150)
    expect(s2Built.upstreamUnits.reduce((s, u) => s + u.durationSec, 0)).toBe(150)
  })

  it('includes explicit ±15% total-duration conservation budget and 6–12s clip guidance in both parallel chunk and single-call S4 prompts', () => {
    const units = makeUnits(10, 10)
    const chunk = partitionUpstreamUnitsForParallelStoryboard({
      sourceKind: 'scenes',
      units,
      maxShotDuration: 15,
    })[0]
    const videoCaps = {
      supportsFirstLastFrame: true,
      durationRange: { min: 4, max: 30, allowed: [4, 6, 8, 10, 12, 15, 20, 30] },
    }
    const parallelPrompts = buildStage4ParallelChunkPrompts({
      skill: { systemPrompt: '[出镜角色-物品-场景] 系统提示词', fewShotExamples: [] },
      maxShotDuration: 15,
      videoModelKey: 'topenrouter::doubao-seedance-2-5-260628',
      videoCaps,
      aspectRatio: '9:16',
      visualStyle: { name: '写实', prompt: '电影质感' },
      stageParams: {},
      upstreamTitle: '山药棒',
      upstreamSourceKind: 'beats',
      chunk,
      totalChunkLabel: '第 1/2 段',
      assetContextJson: '{"assets":[]}',
    })
    const expectedMin = Math.round(chunk.targetSec * 0.85)
    const expectedMax = Math.round(chunk.targetSec * 1.15)
    expect(parallelPrompts.systemPrompt).toContain('禁止生成字幕、花字')
    expect(parallelPrompts.systemPrompt).toContain('±15%')
    expect(parallelPrompts.systemPrompt).toContain('6–12 秒')
    expect(parallelPrompts.userPrompt).toContain('±15%')
    expect(parallelPrompts.userPrompt).toContain(`${expectedMin}–${expectedMax} 秒`)
    expect(parallelPrompts.userPrompt).toContain('6–12 秒')

    const singlePrompts = buildStage4SingleStoryboardPrompts({
      skill: { systemPrompt: '系统提示词', fewShotExamples: [] },
      maxShotDuration: 15,
      videoModelKey: 'topenrouter::doubao-seedance-2-5-260628',
      videoCaps,
      aspectRatio: '9:16',
      visualStyle: { name: '写实', prompt: '电影质感' },
      stageParams: {},
      upstreamUnitCount: 6,
      upstreamDurationSec: 60,
      expectedShots: 5,
      effectiveRequestedShotCount: 0,
      assetContextJson: '{"assets":[]}',
      compactUpstreamJson: '{"beats":[]}',
    })
    expect(singlePrompts.systemPrompt).toContain('禁止生成字幕、花字')
    expect(singlePrompts.systemPrompt).toContain('±15%')
    expect(singlePrompts.systemPrompt).toContain('51–69 秒')
    expect(singlePrompts.systemPrompt).toContain('6–12 秒')
    expect(singlePrompts.userPrompt).toContain('±15%')
    expect(singlePrompts.userPrompt).toContain('51–69 秒')
    expect(singlePrompts.userPrompt).toContain('6–12 秒')
  })

  it('caps parallel storyboard chunk density at ~8 beats per chunk for short high-density dramas', () => {
    const units = makeUnits(33, 5.6)
    const chunks = partitionUpstreamUnitsForParallelStoryboard({
      sourceKind: 'beats',
      units,
      maxShotDuration: 45,
      preserveInputGroups: false,
    })
    expect(chunks.length).toBeGreaterThanOrEqual(5)
    expect(chunks.every((c) => c.units.length <= 10)).toBe(true)
  })
})
