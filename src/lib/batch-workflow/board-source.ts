import {
  buildOriginalScriptFromPastedText,
  type BatchItemDTO,
  type StoryboardArtifact,
  type StoryboardMode,
} from './types'
import { letters, shotTimeline } from '../skill-agent/shot-timeline.mjs'
import type { Cut } from './grouped-script'
import { activeRewrite } from './stage-integrity'

// Reparse legacy timed imports for this request only. Never replace the saved draft or its asset identity.
export function boardSource(item: BatchItemDTO) {
  const src = item.stageOutputs.script_analysis
  if (activeRewrite(item) || src?.sourceMode !== 'pasted_script') return src
  const text = src.editedScriptText?.trim() || src.fullScriptText || item.inputPayload?.pastedScript
  if (!text) return src
  const parsed = buildOriginalScriptFromPastedText({ pastedScript: text, title: src.title })
  // If S1 already produced LLM-standardized beats with structured locations and the user didn't edit
  // the raw script text (nor is it a grouped-cut script), keep the rich S1 artifact intact.
  const hasStandardizedLocations = src.beats.length > 0 && src.beats.some((b) => Boolean(b.location?.trim()))
  if (hasStandardizedLocations && !src.editedScriptText && !parsed.beats.some((b) => b.cuts) && !parsed.groupIssue) {
    return src
  }
  // A declared whole-film duration is an upper bound, never a target for a partial excerpt.
  const declared = Number(
    text.match(
      /^\s*(?:全片总时长|原剧本时间码合计|总时长|Total duration)\s*[:：]?\s*(\d+(?:\.\d+)?)\s*(?:秒|s\b)/im,
    )?.[1],
  )
  if (declared > 0 && parsed.estimatedDurationSec > declared * 1.5 && !parsed.groupIssue) {
    return {
      ...parsed,
      groupIssue: `原稿标注 ${declared} 秒，解析得到 ${parsed.estimatedDurationSec} 秒，偏差过大。请先核对分组与时间码。`,
    }
  }
  if (
    !parsed.beats.some((b) => b.cuts) &&
    /(?:小镜号|子镜号|小镜头|子镜头)\s*\d/.test(text) &&
    /(?:大镜头|镜头组|镜组)\s*\d/.test(text) &&
    !parsed.groupIssue
  ) {
    return { ...parsed, groupIssue: '检测到多层分镜，但未能确认完整分组，请核对镜组编号和时间码。' }
  }
  return parsed.groupIssue || parsed.beats.some((b) => b.explicitTiming) || src.editedScriptText ? parsed : src
}
export function boardScenes(item: BatchItemDTO) {
  return (
    activeRewrite(item)?.scenes ??
    boardSource(item)?.beats?.map((b) => ({
      sceneIndex: b.beatIndex,
      cuts: b.cuts,
      dialogue: b.dialogue,
      voiceover: b.voiceover,
      durationSec: Number((Number(b.endSec) - Number(b.startSec)).toFixed(3)),
    }))
  )
}
export const modes = { strict: '严格还原', director: '导演优化', free: '自由编排' }
export function modeFor(item: BatchItemDTO, mode?: StoryboardMode, src = boardSource(item)): StoryboardMode {
  if (mode === 'strict' || mode === 'director' || mode === 'free') return mode
  return !activeRewrite(item) &&
    src?.sourceMode === 'pasted_script' &&
    src.beats.length &&
    src.beats.every((b) => b.explicitTiming && (b.cuts?.length || /镜头|分镜|Shot|镜\s*\d/i.test(b.sceneHeading)))
    ? 'strict'
    : 'director'
}
export function groupedConflict(src: ReturnType<typeof boardSource>, max: number) {
  if (src?.groupIssue) return src.groupIssue
  if (!src?.beats?.some((b) => b.cuts)) return
  const required = Math.max(...src.beats.map((b) => Number((Number(b.endSec) - Number(b.startSec)).toFixed(3))))
  if (required > max)
    return `原稿共 ${src.beats.length} 个镜组，最长 ${required} 秒，超过当前单镜上限 ${max} 秒。请提高上限或选择支持更长时长的模型。`
}
export function modeInstruction(mode: StoryboardMode) {
  const policy =
    mode === 'strict'
      ? '逐条一对一还原，不合并、不拆分、不改变顺序，按每条给出的 durationSec 和原稿景别、运镜、动作、节奏执行。'
      : mode === 'free'
        ? '可自由设计镜头、拆合和调度，完整覆盖剧情与原声。'
        : '保留剧情和台词，允许优化景别、动作和节奏。'
  return `编排模式：${modes[mode]}。${policy}不得补写或删除对白，留白保持无台词。每镜必须填写 shotType 和 cameraMovement，与 videoPrompt 一致。`
}
export function fitTime(seconds: number, allowed: readonly number[]) {
  if (!allowed.length) throw Error('当前模型和单镜上限没有共同可用的时长，请调整后再生成。')
  return allowed.reduce((best, x) =>
    Math.abs(seconds - x) < Math.abs(seconds - best) ||
    (Math.abs(seconds - x) === Math.abs(seconds - best) && x > best)
      ? x
      : best,
  )
}
// Only accept a split quote when the original explicitly joins the cuts.
// Compare every speech window in order so unrelated captions, actions or a
// repeated line elsewhere cannot supply missing words.
export function alignedSpeechTrack(text: string, duration: number, source: Cut[]) {
  if (!source.length || source[0].carry || !Number.isFinite(duration)) return
  const timeline = shotTimeline(text, duration, source)
  const { cuts, missing } = timeline
  if (missing.length || cuts.length < source.length || cuts.length > source.length + 1) return
  for (let i = 0; i < source.length; i++) {
    if (
      source[i].id !== cuts[i].id ||
      cuts[i].end > duration ||
      cuts[i].start >= cuts[i].end ||
      (i && cuts[i].start < cuts[i - 1].end)
    )
      return
  }
  const tail = cuts[source.length]
  if (
    tail &&
    (tail.id ||
      Math.abs(tail.start - cuts[source.length - 1].end) > 0.001 ||
      Math.abs(tail.end - duration) > 0.001 ||
      tail.start >= tail.end ||
      tail.lines.length ||
      !/(?:不新增|无新|无新增|没有新)(?:台词|对白|旁白|原声)|no new (?:dialogue|speech)/i.test(tail.body))
  )
    return
  return timeline
}

export function matchesContinuousSpeech(text: string, duration: number, source: Cut[], requireSplit = true) {
  const timeline = alignedSpeechTrack(text, duration, source)
  if (!timeline) return false
  let split = false
  let count = 0
  for (let i = 0; i < source.length; ) {
    const start = i
    const expected = Array.from((source[i].line || '').matchAll(/[“「"]([^”」"\n]+)[”」"]/g), (m) =>
      letters(m[1]),
    ).join('')
    let actual = ''
    do {
      const cut = timeline.cuts[i]
      if (cut.id !== source[i].id || (i > start && (source[i].line || cut.start !== timeline.cuts[i - 1].end)))
        return false
      const words = letters(cut.lines.join(''))
      if (i === start && expected && !words) return false
      if (i > start && words) split = true
      actual += words
      count += cut.lines.length
      i++
    } while (source[i]?.carry)
    if (actual !== expected) return false
  }
  return (!requireSplit || split) && count === timeline.entries.filter((q) => q.kind === 'speech').length
}

export class StrictBoardError extends Error {}
export function verifyStrictShots(
  raw: unknown,
  units: readonly { unitIndex: number; durationSec: number; payload?: unknown }[],
) {
  if (!Array.isArray(raw) || raw.length !== units.length)
    throw new StrictBoardError(`严格还原需要一一对应的 ${units.length} 镜，请核对镜数。`)
  units.forEach(({ unitIndex, durationSec }, i) => {
    const s = raw[i]
    const cuts = (units[i].payload as import('./types').OriginalScriptBeat | undefined)?.cuts
    if (cuts) {
      const prompt = String(s?.videoPrompt || '').replace(/[^\p{L}\p{N}]/gu, '')
      let pos = 0
      checkLines: for (const cut of cuts) {
        for (const match of (cut.line || '').matchAll(/[“「"]([^”」"\n]+)[”」"]/g)) {
          const line = match[1].replace(/[^\p{L}\p{N}]/gu, '')
          const at = prompt.indexOf(line, pos)
          if (at < 0 && matchesContinuousSpeech(String(s?.videoPrompt || ''), durationSec, cuts)) break checkLines
          if (at < 0) throw new StrictBoardError(`第 ${unitIndex} 组小镜 ${cut.id} 的原声未按序保留，请核对。`)
          pos = at + line.length
        }
      }
    }
    if (
      Number(s?.sceneIndex) !== unitIndex ||
      Number(s?.sceneEndIndex ?? unitIndex) !== unitIndex ||
      !Number.isFinite(Number(s?.durationSec)) || Math.abs(Number(s?.durationSec) - durationSec) > 0.001
    )
      throw new StrictBoardError(
        `严格还原第 ${unitIndex} 条应单独对应一镜，时长 ${durationSec} 秒，请核对编号和时长。`,
      )
  })
}
export function promptCamera(text: string) {
  const body = text.replace(/“[^”]*”|"[^"\n]*"/g, '')
  const shotType = body.match(/大特写|特写|近景|中近景|中远景|中景|大全景|全景|远景/)?.[0]
  const cameraMovement =
    body.match(
      /(?:镜头|机位|摄像机)(?:向前|向后)?((?:缓慢|缓缓|快速|轻微)?(?:推进|拉升|上升|横移|推近|拉远|跟拍|环绕|后拉|摇移))/,
    )?.[1] ?? body.match(/固定机位|固定镜头|静止机位|缓推|跟拍|推镜|拉镜/)?.[0]
  return { shotType, cameraMovement }
}
const key = (v: string) =>
  v
    .replace(/静止|固定机位|固定镜头/g, '固定')
    .replace(/上升/g, '拉升')
    .replace(/推近/g, '推进')
    .replace(/缓慢|缓缓|镜头/g, '')
export function boardTimelines(item: BatchItemDTO, shots: StoryboardArtifact['shots'], source = boardSource(item)) {
  const beats = activeRewrite(item) ? undefined : source?.beats
  const aligned =
    beats?.length === shots.length &&
    shots.every((s, i) => s.sceneIndex === beats[i].beatIndex && (s.sceneEndIndex ?? s.sceneIndex) === s.sceneIndex)
  return shots.map((s, i) => shotTimeline(s.videoPrompt || '', s.durationSec, aligned ? beats?.[i]?.cuts : undefined))
}

export function boardFindings(
  item: BatchItemDTO,
  shots: StoryboardArtifact['shots'],
  tracks?: ReturnType<typeof boardTimelines>,
) {
  const rewrite = activeRewrite(item)
  const source = boardSource(item)
  const beats = rewrite ? undefined : source?.beats
  const expected = rewrite?.scenes?.map((s) => s.sceneIndex) ?? beats?.map((b) => b.beatIndex) ?? []
  const notices: string[] = []
  if (!rewrite && source?.groupIssue) notices.push(source.groupIssue)
  if (!rewrite && beats?.some((b) => b.cuts) && shots.length !== beats.length)
    notices.push(`原稿为 ${beats.length} 个镜组，当前 ${shots.length} 镜，请核对分组后再生成视频。`)
  if (!expected.length) notices.push('未取得可核对的剧本，覆盖和对白未检查。')
  const target = rewrite?.estimatedDurationSec ?? source?.estimatedDurationSec
  const total = Number(shots.reduce((sum, s) => sum + s.durationSec, 0).toFixed(3))
  if (target && Math.abs(total - target) > target * 0.15)
    notices.push(`分镜 ${total} 秒，剧本 ${target} 秒，偏差超过 15%。`)
  const covered = new Set<number>()
  const expectedSet = new Set(expected)
  const original = new Map(beats?.map((b) => [b.beatIndex, b]))
  const oneToOne =
    beats?.length === shots.length &&
    shots.every((s, i) => s.sceneIndex === beats[i].beatIndex && (s.sceneEndIndex ?? s.sceneIndex) === s.sceneIndex)
  const exterior: number[] = []
  const timeline = tracks ?? boardTimelines(item, shots, source)
  for (const [index, shot] of shots.entries()) {
    const at = `第 ${shot.shotIndex} 镜`
    const track = timeline[index]
    const label = /^\s*(?:【|\[)\s*(?:镜头|shot)\s*#?\s*(\d{1,6})\s*(?:】|\])/i.exec(shot.videoPrompt || '')
    if (label && Number(label[1]) !== shot.shotIndex)
      notices.push(`${at} · 提示词开头标为「${label[0].trim()}」，可能是分段内编号，请确认。`)
    for (const issue of track.issues) notices.push(`${at} · ${issue}`)
    const first = shot.sceneIndex,
      last = shot.sceneEndIndex ?? first
    for (let n = first; n <= Math.min(last, first + 2000); n++) covered.add(n)
    const camera = promptCamera(shot.videoPrompt || '')
    for (const field of ['shotType', 'cameraMovement'] as const) {
      const label = field === 'shotType' ? '景别' : '运镜'
      const value = shot[field]
      const d = oneToOne ? original.get(first)?.directions : undefined
      const specified = field === 'shotType' ? d?.['景别'] : d?.['运镜'] || d?.['镜头运动']
      if (specified && value && value !== '待核对' && key(value) !== key(specified))
        notices.push(`${at}${label}与原稿「${specified}」不同，请确认是否有意调整。`)
      if (!value || value === '待核对') notices.push(`${at}${label}未明确，请核对。`)
      else if (
        camera[field] &&
        key(value) !== key(camera[field]) &&
        !(
          track.cuts.length > 1 &&
          (/组合|组接|多段|分段|多镜|多景别|切换|内含|[、→]|montage|multiple/i.test(value) ||
            key(value).includes(key(camera[field])))
        )
      )
        notices.push(`${at}${label}「${value}」与提示词「${camera[field]}」可能不一致。`)
    }
    const visual = (shot.videoPrompt || '').split('镜尾')[0].replace(/“[^”]*”/g, '')
    if (/(?:[5-9]|\d{2,}|[五六七八九十百])\s*[枚只个人颗件盏辆块]/.test(visual))
      notices.push(`${at}需要稳定呈现多个对象，请核对数量、位置和颜色。`)
    if (
      (
        visual.match(
          /汇聚|成形|扩散|升起|落地|抬眼|扬起|闪烁|挥手|扫过|转身|前倾|后退|搓手|抬起|抓住|递给|消失|渐隐/g,
        ) || []
      ).length > Math.max(3, shot.durationSec)
    )
      notices.push(`${at}连续动作密集，请检查单镜内能否完成。`)
    if (/日内.{0,8}(?:街头|街道|室外|户外)|夜外.{0,5}室内/.test(visual)) exterior.push(shot.shotIndex)
  }
  if (exterior.length) notices.push(`第 ${exterior.join('、')} 镜内外景描述可能冲突。`)
  const missing = expected.filter((n) => !covered.has(n))
  if (missing.length) notices.unshift(`未找到第 ${missing.join('、')} 条剧本对应的分镜，请核对来源编号。`)
  if (expected.length && [...covered].some((n) => !expectedSet.has(n)))
    notices.push('存在超出当前剧本的来源编号，请核对旧稿对应关系。')
  return notices
}
