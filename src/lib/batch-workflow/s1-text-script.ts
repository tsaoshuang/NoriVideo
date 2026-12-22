import { BUILTIN_SKILL_PACKAGE_FILES } from './builtin-skill-packages.generated'
import {
  buildOriginalScriptFromPastedText,
  formatPastedScriptTimecode,
  isNamedCharacterSpeaker,
  normalizeScriptDialogueLines,
  parseExplicitTimecodeRange,
  syncBeatDialogueFields,
  type OriginalScriptArtifact,
  type OriginalScriptBeat,
} from './types'

export interface S1ExecutionMeta {
  modelKey?: string | null
}

export const S1_TEXT_CHUNK_THRESHOLD_CHARS = 4000
export const S1_TEXT_CHUNK_TARGET_CHARS = 3000
export const S1_TEXT_CHUNK_CONCURRENCY = 4

export interface S1LlmJsonCallResult {
  json: Record<string, unknown>
  modelKey: string
  usage?: { inputTokens: number; outputTokens: number }
  chargedCostCny?: number
}

export type S1LlmJsonCaller = (params: {
  action: string
  systemPrompt: string
  userPrompt: string
  maxTokens: number
}) => Promise<S1LlmJsonCallResult>

function cleanStr(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback
}

function asRec(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function inferLocationFromSceneHeading(heading: string): string {
  const cleaned = heading
    .replace(/^#+\s*/, '')
    .replace(/^[【[]\s*/, '')
    .replace(/\s*[】\]]$/, '')
    .trim()
  const parts = cleaned.split(/[｜|]/).map((p) => p.trim()).filter(Boolean)
  const stripPrefix = (s: string) =>
    s
      .replace(/^(?:第\s*[0-9一二三四五六七八九十百千零两]+\s*[场幕镜集段拍]|场景\s*[0-9一二三四五六七八九十百千零两]+|场次\s*[0-9一二三四五六七八九十百千零两]+|场\s*[0-9一二三四五六七八九十百千零两]+|Scene\s*\d+|Act\s*\d+|Part\s*\d+|Shot\s*\d+|S\d+)\s*[:：·•\-—.\s]*/i, '')
      .replace(/^.*?[（(]\s*\d{1,2}:\d{2}(?::\d{2})?\s*[-–—~至]\s*\d{1,2}:\d{2}(?::\d{2})?\s*[）)]\s*/, '')
      .replace(/^\d{1,2}:\d{2}(?::\d{2})?\s*[-–—~至]\s*\d{1,2}:\d{2}(?::\d{2})?\s*[·•\-—\s]*/, '')
      .replace(/^(?:INT\.?\s*\/\s*EXT\.?|EXT\.?\s*\/\s*INT\.?|INT\.?|EXT\.?|内景|外景|内|外|夜晚|白天|清晨|黄昏|傍晚|深夜|凌晨|日|夜|晨|昏)\s*[:：·•\-—.\s]*/i, '')
      .trim()

  const left = stripPrefix(parts[0] || cleaned)
  if (left && !/^(?:段落|片段|部分|小节|镜头|节拍|分镜)\s*\d*$/i.test(left)) return left
  for (const part of parts.slice(1)) {
    const right = stripPrefix(part)
    if (right && !/^(?:段落|片段|部分|小节|镜头|节拍|分镜)\s*\d*$/i.test(right)) return right
  }
  return ''
}

function fillMissingBeatLocations(artifact: OriginalScriptArtifact): OriginalScriptArtifact {
  let lastLocation = artifact.locations[0]?.name || ''
  const beats = artifact.beats.map((beat) => {
    const existing = cleanStr(beat.location)
    if (existing && !/^(?:段落|片段)\s*\d*$/i.test(existing)) {
      lastLocation = existing
      return beat
    }
    const inferred = inferLocationFromSceneHeading(beat.sceneHeading) || lastLocation || '主场景'
    lastLocation = inferred
    return { ...beat, location: inferred }
  })
  return { ...artifact, beats }
}

/**
 * Exempt fast-path: only standard JSON script imports or strict grouped-script formats
 * (with explicit cuts, continuous valid timecodes, and no groupIssue) bypass LLM.
 */
export function tryFastMapExemptScript(params: {
  pastedScript: string
  title?: string
  durationTargetSec?: number
}): OriginalScriptArtifact | null {
  const trimmed = params.pastedScript.trim()
  if (!trimmed) return null

  if (trimmed.startsWith('{')) {
    try {
      const parsedJson = JSON.parse(trimmed) as unknown
      if (parsedJson && typeof parsedJson === 'object' && !Array.isArray(parsedJson)) {
        const obj = parsedJson as Record<string, unknown>
        const rawBeats = Array.isArray(obj.beats) ? obj.beats : Array.isArray(obj.scenes) ? obj.scenes : null
        if (rawBeats && rawBeats.length > 0) {
          const beats: OriginalScriptBeat[] = rawBeats.map((entry, idx) => {
            const rec = asRec(entry)
            const startRaw = Number(rec.startSec ?? rec.start_time)
            const endRaw = Number(rec.endSec ?? rec.end_time)
            const startSec = Number.isFinite(startRaw) && startRaw >= 0 ? startRaw : null
            const endSec = Number.isFinite(endRaw) && endRaw >= 0 ? endRaw : null
            const location = cleanStr(rec.location) || inferLocationFromSceneHeading(cleanStr(rec.sceneHeading)) || '主场景'
            const lines = normalizeScriptDialogueLines(rec.dialogueLines ?? rec.lines, {
              dialogue: cleanStr(rec.dialogue),
              voiceover: cleanStr(rec.voiceover),
              speaker: cleanStr(rec.speaker),
            })
            const baseBeat: OriginalScriptBeat = {
              beatIndex: idx + 1,
              ...(startSec !== null ? { startSec } : {}),
              ...(endSec !== null ? { endSec } : {}),
              ...(startSec !== null && endSec !== null ? { explicitTiming: true } : {}),
              ...(cleanStr(rec.timecode) ? { timecode: cleanStr(rec.timecode) } : {}),
              location,
              sceneHeading: cleanStr(rec.sceneHeading, location),
              visualAction: cleanStr(rec.visualAction ?? rec.action, ''),
              dialogue: cleanStr(rec.dialogue, ''),
              ...(cleanStr(rec.voiceover) ? { voiceover: cleanStr(rec.voiceover) } : {}),
              ...(cleanStr(rec.sfxOrMusic) ? { sfxOrMusic: cleanStr(rec.sfxOrMusic) } : {}),
              ...(cleanStr(rec.hookNote) ? { hookNote: cleanStr(rec.hookNote) } : {}),
            }
            return lines.length > 0 ? syncBeatDialogueFields(baseBeat, lines) : baseBeat
          })
          const title = cleanStr(obj.title, cleanStr(params.title, '导入标准剧本'))
          const est = Number(obj.estimatedDurationSec)
          return fillMissingBeatLocations({
            sourceMode: 'pasted_script',
            title,
            summary: cleanStr(obj.summary, title),
            ...(cleanStr(obj.genre) ? { genre: cleanStr(obj.genre) } : {}),
            estimatedDurationSec: Number.isFinite(est) && est > 0 ? est : Math.max(15, beats.length * 6),
            ...(cleanStr(obj.hookAnalysis) ? { hookAnalysis: cleanStr(obj.hookAnalysis) } : {}),
            characters: Array.isArray(obj.characters)
              ? obj.characters.map((c, idx) => {
                  const cr = asRec(c)
                  return {
                    name: cleanStr(cr.name, `角色${idx + 1}`),
                    role: cleanStr(cr.role, idx === 0 ? '主角' : '角色'),
                    traits: cleanStr(cr.traits ?? cr.persona, ''),
                    ...(cleanStr(cr.visualNote) ? { visualNote: cleanStr(cr.visualNote) } : {}),
                  }
                })
              : [],
            locations: Array.isArray(obj.locations)
              ? obj.locations.map((l, idx) => {
                  const lr = asRec(l)
                  return { name: cleanStr(lr.name, `场景${idx + 1}`), description: cleanStr(lr.description, '') }
                })
              : [],
            props: Array.isArray(obj.props)
              ? obj.props.map((p, idx) => {
                  const pr = asRec(p)
                  return { name: cleanStr(pr.name, `道具${idx + 1}`), description: cleanStr(pr.description, '') }
                })
              : [],
            beats,
            fullScriptText: cleanStr(obj.fullScriptText, trimmed),
            cutHints: [],
            arkFileId: null,
            arkModel: null,
            rawAnalysisText: null,
          })
        }
      }
    } catch {
      // Not valid JSON; continue to grouped-script or LLM path.
    }
  }

  const parsed = buildOriginalScriptFromPastedText({
    title: params.title,
    pastedScript: trimmed,
    durationTargetSec: params.durationTargetSec,
  })
  const isStrictGrouped =
    !parsed.groupIssue &&
    parsed.beats.length > 0 &&
    parsed.beats.every((b) => Array.isArray(b.cuts) && b.cuts.length > 0 && b.explicitTiming === true)
  if (isStrictGrouped) {
    return fillMissingBeatLocations(parsed)
  }
  return null
}

/**
 * Builds the S1 text-script standardization system prompt, sharing output-schema.json
 * and speaker-evidence-rules.md enums with `sa-commerce-viral-deconstruct` while
 * removing video-frame/lip-sync rules.
 */
export function buildS1TextScriptSystemPrompt(): string {
  const pkgFiles = BUILTIN_SKILL_PACKAGE_FILES['sa-commerce-viral-deconstruct'] || {}
  const outputSchema = pkgFiles['assets/output-schema.json'] || ''
  const speakerRulesRaw = pkgFiles['references/speaker-evidence-rules.md'] || ''
  const speakerRules = speakerRulesRaw
    .replace(/1\.\s*明确同步说话口型和真实声源。\s*\n?/, '1. 文本剧本中明确标注的说话人前缀、动作归属与引号归属。\n')
    .replace(/5\.\s*景别、画面占比、动作幅度和单独嘴部微动作。\s*\n?/, '')
    .replace(/镜头拍到的人不一定是说话人。[\s\S]*?不能单独证明正在说话。\s*\n?/g, '')

  return [
    '你是 LanmiaoTV 的文本剧本标准化解析师（S1 剧本分析阶段）。',
    '任务是将用户粘贴或导入的多格式文字剧本，忠实解析为与视频拆解完全同构的 S1 `OriginalScriptArtifact` 标准 JSON，供 S2/S3/S4 直接消费。',
    '只输出一个合法 JSON 对象。严禁输出 Markdown、代码围栏、前言或解释。',
    '',
    '## 核心规则（文本剧本标准化）',
    '1. **严格忠实原稿（防瞎编红线）**：',
    '   - 严禁续写剧情、严禁补造原稿不存在的人物/道具/事件、严禁润色或改写原台词。',
    '   - `dialogueLines[].text` 必须逐字保留原台词，不得合并删除或改写成摘要。',
    '2. **强制真实物理场景 `location`**：',
    '   - 每条 `beats[]` 必须填写 `location`（真实物理地点名称，如「出租屋」「医院走廊」「公司茶水间」）。',
    '   - 严禁将 `location` 或 `sceneHeading` 写为「段落 1」「段落 2」「片段 N」「未知」或空串；无新场头标记的连续动作/对白节拍继承上一场真实物理地点。',
    '   - `sceneHeading` 写规范场头（如「第一场｜夜晚·出租屋」）。',
    '3. **时间码守恒规则**：',
    '   - 若原稿自带明确时间码（如 `00:00-00:18`），100% 保留 `startSec`、`endSec`、`timecode` 并设置 `explicitTiming: true`。',
    '   - 若原稿无时间码，严禁编造虚构时间锚点，省略 `startSec`/`endSec` 与 `explicitTiming`。',
    '4. **资产完整提取**：',
    '   - `characters[]`：仅提取实际出场人物，包含 `name`、`role`、`traits`、`visualNote`（外貌/服化道线索）。旁白/画外音/内心独白/说话人未明不得创建为人物资产。',
    '   - `locations[]`：提取实际出现的独立物理空间及静态视觉描述。',
    '   - `props[]`：提取被拿取、使用、展示或推动剧情的关键道具。',
    '',
    '## 台词结构化规范（与 sa-commerce-viral-deconstruct 共享枚举）',
    speakerRules,
    '',
    '## 输出 JSON Schema 契约（每条 beat 额外必须包含 `location` 字符串字段）',
    outputSchema,
  ]
    .filter(Boolean)
    .join('\n')
}

const SCENE_SPLIT_HEADING_RE =
  /^(?:#{1,6}\s*|【|\[)?(?:第\s*[0-9一二三四五六七八九十百千零两]+\s*[场幕镜集段拍]|场景\s*\d+|场次\s*\d+|Scene\s*\d+|Act\s*\d+|Part\s*\d+)/i

/**
 * Splits a long script (> 4,000 chars) along scene headings or blank lines into
 * ~2,500-3,500 char chunks for parallel LLM normalization.
 */
export function splitScriptTextIntoChunks(
  text: string,
  targetChars = S1_TEXT_CHUNK_TARGET_CHARS,
): string[] {
  const normalized = text.replace(/\r\n?/g, '\n').trim()
  if (normalized.length <= S1_TEXT_CHUNK_THRESHOLD_CHARS) return [normalized]

  const lines = normalized.split('\n')
  const blocks: string[] = []
  let buf: string[] = []

  const flush = () => {
    const joined = buf.join('\n').trim()
    if (joined) blocks.push(joined)
    buf = []
  }

  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) {
      flush()
      continue
    }
    if (buf.length > 0 && SCENE_SPLIT_HEADING_RE.test(trimmed)) {
      flush()
    }
    buf.push(line)
  }
  flush()

  const chunks: string[] = []
  let current = ''
  for (const block of blocks) {
    if (!current) {
      current = block
      continue
    }
    if (current.length + block.length + 2 <= targetChars + 500) {
      current = `${current}\n\n${block}`
    } else {
      chunks.push(current)
      current = block
    }
  }
  if (current) chunks.push(current)

  return chunks.length > 0 ? chunks : [normalized]
}

function normalizeTextForComparison(text: string): string {
  return text.replace(/[\s“”"'‘’《》【】()（）「」『』，。！？、,.!?;:：；\-—…·]/g, '').toLowerCase()
}

/**
 * Extracts likely dialogue snippets from raw script text for programmatic fidelity verification.
 */
export function extractSourceDialogueSnippets(rawText: string): string[] {
  const snippets: string[] = []
  const seen = new Set<string>()
  const pushSnippet = (candidate: string) => {
    const trimmed = candidate.trim()
    const norm = normalizeTextForComparison(trimmed)
    if (norm.length < 3 || seen.has(norm)) return
    seen.add(norm)
    snippets.push(trimmed)
  }

  for (const rawLine of rawText.replace(/\r\n?/g, '\n').split('\n')) {
    const line = rawLine.trim()
    if (!line) continue
    // Quoted speech
    for (const m of line.matchAll(/[“"「『]([^”"」』]{3,120})[”"」』]/g)) {
      pushSnippet(m[1])
    }
    // Speaker: dialogue pattern (exclude metadata keys)
    const speakerMatch = line.match(
      /^([^\s:：，。！？、()（）[\]【】「」"“]{1,14})(?:\s*[（(][^）)]{1,24}[）)])?\s*[:：]\s*(.+)$/,
    )
    if (speakerMatch) {
      const key = speakerMatch[1]
      const val = speakerMatch[2].trim()
      if (
        !/^(?:片名|剧名|标题|题材|类型|风格|画风|时长|集数|字数|场景|场次|地点|时间|时间码|画面|动作|画面描述|景别|运镜|音效|配乐|字幕|花字|备注|说明|简介|大纲)$/i.test(key) &&
        !/^(?:[（(【]?\s*(?:无|无台词|无对白|静默|留白)\s*[）)】]?|[-—]+)$/.test(val)
      ) {
        pushSnippet(val)
      }
    }
  }
  return snippets
}

export function evaluateDialogueCoverage(
  sourceSnippets: readonly string[],
  beats: readonly OriginalScriptBeat[],
): { coverage: number; missing: string[] } {
  if (sourceSnippets.length === 0) return { coverage: 1, missing: [] }
  const combinedNorm = normalizeTextForComparison(
    beats
      .map((b) => [b.dialogue, b.voiceover, ...(b.dialogueLines || []).map((l) => l.text)].filter(Boolean).join(' '))
      .join(' '),
  )
  const missing: string[] = []
  let coveredChars = 0
  let totalChars = 0
  for (const snippet of sourceSnippets) {
    const norm = normalizeTextForComparison(snippet)
    totalChars += norm.length
    if (combinedNorm.includes(norm)) {
      coveredChars += norm.length
    } else {
      missing.push(snippet)
    }
  }
  return {
    coverage: totalChars > 0 ? coveredChars / totalChars : 1,
    missing,
  }
}

export function hasExplicitSourceTimecodes(rawText: string): boolean {
  return rawText.split('\n').some((line) => parseExplicitTimecodeRange(line) !== null)
}

function normalizeLlmJsonToPartialArtifact(params: {
  raw: Record<string, unknown>
  fallbackTitle: string
}): {
  title: string
  summary: string
  genre?: string
  hookAnalysis?: string
  estimatedDurationSec?: number
  characters: OriginalScriptArtifact['characters']
  locations: OriginalScriptArtifact['locations']
  props: OriginalScriptArtifact['props']
  beats: OriginalScriptBeat[]
} {
  const raw = params.raw
  const title = cleanStr(raw.title, params.fallbackTitle || '标准化剧本')
  const rawBeats = Array.isArray(raw.beats) ? raw.beats : Array.isArray(raw.scenes) ? raw.scenes : []

  let lastLocation = ''
  const beats: OriginalScriptBeat[] = rawBeats.map((entry, idx) => {
    const obj = asRec(entry)
    const startRaw = Number(obj.startSec ?? obj.start_time)
    const endRaw = Number(obj.endSec ?? obj.end_time)
    const startSec = Number.isFinite(startRaw) && startRaw >= 0 ? startRaw : null
    const endSec = Number.isFinite(endRaw) && endRaw >= 0 ? endRaw : null
    const rawHeading = cleanStr(obj.sceneHeading)
    const rawLoc = cleanStr(obj.location)
    const cleanedLoc =
      rawLoc && !/^(?:段落|片段)\s*\d*$/i.test(rawLoc)
        ? rawLoc
        : inferLocationFromSceneHeading(rawHeading) || lastLocation || '主场景'
    lastLocation = cleanedLoc

    const sceneHeading =
      rawHeading && !/^(?:段落|片段)\s*\d*$/i.test(rawHeading) ? rawHeading : cleanedLoc

    const timecode =
      cleanStr(obj.timecode) ||
      (startSec !== null && endSec !== null
        ? `${formatPastedScriptTimecode(startSec)} - ${formatPastedScriptTimecode(endSec)}`
        : undefined)

    const lines = normalizeScriptDialogueLines(obj.dialogueLines ?? obj.lines ?? obj.utterances, {
      dialogue: cleanStr(obj.dialogue),
      voiceover: cleanStr(obj.voiceover),
      speaker: cleanStr(obj.speaker),
    })

    const baseBeat: OriginalScriptBeat = {
      beatIndex: idx + 1,
      ...(startSec !== null ? { startSec } : {}),
      ...(endSec !== null ? { endSec } : {}),
      ...(obj.explicitTiming === true || (startSec !== null && endSec !== null) ? { explicitTiming: true } : {}),
      ...(timecode ? { timecode } : {}),
      location: cleanedLoc,
      sceneHeading,
      visualAction: cleanStr(obj.visualAction ?? obj.action ?? obj.visual, ''),
      dialogue: cleanStr(obj.dialogue, ''),
      ...(cleanStr(obj.voiceover) ? { voiceover: cleanStr(obj.voiceover) } : {}),
      ...(cleanStr(obj.sfxOrMusic ?? obj.sfx) ? { sfxOrMusic: cleanStr(obj.sfxOrMusic ?? obj.sfx) } : {}),
      ...(cleanStr(obj.hookNote ?? obj.note) ? { hookNote: cleanStr(obj.hookNote ?? obj.note) } : {}),
    }
    return lines.length > 0 ? syncBeatDialogueFields(baseBeat, lines) : baseBeat
  })

  const characters = (Array.isArray(raw.characters) ? raw.characters : [])
    .map((entry, idx) => {
      const obj = asRec(entry)
      const name = cleanStr(obj.name, `角色${idx + 1}`)
      return {
        name,
        role: cleanStr(obj.role, idx === 0 ? '主角' : '角色'),
        traits: cleanStr(obj.traits ?? obj.persona, ''),
        ...(cleanStr(obj.visualNote ?? obj.appearance) ? { visualNote: cleanStr(obj.visualNote ?? obj.appearance) } : {}),
      }
    })
    .filter((c) => isNamedCharacterSpeaker(c.name))

  const locations = (Array.isArray(raw.locations) ? raw.locations : []).map((entry, idx) => {
    const obj = asRec(entry)
    return {
      name: cleanStr(obj.name, `场景${idx + 1}`),
      description: cleanStr(obj.description, ''),
    }
  })

  const props = (Array.isArray(raw.props) ? raw.props : []).map((entry, idx) => {
    const obj = asRec(entry)
    return {
      name: cleanStr(obj.name, `道具${idx + 1}`),
      description: cleanStr(obj.description, ''),
    }
  })

  const est = Number(raw.estimatedDurationSec)
  return {
    title,
    summary: cleanStr(raw.summary, ''),
    ...(cleanStr(raw.genre) ? { genre: cleanStr(raw.genre) } : {}),
    ...(cleanStr(raw.hookAnalysis) ? { hookAnalysis: cleanStr(raw.hookAnalysis) } : {}),
    ...(Number.isFinite(est) && est > 0 ? { estimatedDurationSec: est } : {}),
    characters,
    locations,
    props,
    beats,
  }
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let nextIdx = 0
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIdx < items.length) {
      const current = nextIdx
      nextIdx += 1
      results[current] = await fn(items[current], current)
    }
  })
  await Promise.all(workers)
  return results
}

function dedupeByName<T extends { name: string }>(items: readonly T[]): T[] {
  const map = new Map<string, T>()
  for (const item of items) {
    const key = item.name.trim().toLowerCase()
    if (!key) continue
    if (!map.has(key)) map.set(key, item)
  }
  return Array.from(map.values())
}

/**
 * Standardizes a pasted/uploaded text script into an isomorphic `OriginalScriptArtifact`
 * via the S1 text-standardization LLM pipeline, with programmatic fidelity verification
 * and deterministic fallback on consecutive LLM failures.
 */
export async function standardizePastedScriptWithLlm(params: {
  pastedScript: string
  title?: string
  durationTargetSec?: number
  callLlmJson: S1LlmJsonCaller
  executionMeta?: S1ExecutionMeta
}): Promise<OriginalScriptArtifact> {
  const pasted = params.pastedScript.replace(/\r\n?/g, '\n').trim()

  const fastMapped = tryFastMapExemptScript({
    pastedScript: pasted,
    title: params.title,
    durationTargetSec: params.durationTargetSec,
  })
  if (fastMapped) {
    return fastMapped
  }

  const systemPrompt = buildS1TextScriptSystemPrompt()
  const chunks = splitScriptTextIntoChunks(pasted)
  const sourceHasTimecodes = hasExplicitSourceTimecodes(pasted)

  try {
    const chunkResults = await runWithConcurrency(chunks, S1_TEXT_CHUNK_CONCURRENCY, async (chunk, idx) => {
      const userPrompt = [
        params.title ? `剧名/标题参考：${params.title}` : '',
        chunks.length > 1 ? `当前为第 ${idx + 1}/${chunks.length} 段（请仅解析本段内容，严禁续写或重复前段）。` : '',
        sourceHasTimecodes
          ? '注意：原稿包含时间码，请严格保留每条时间码（startSec/endSec/timecode）并标 explicitTiming: true。'
          : '注意：原稿无时间码，严禁编造 startSec/endSec 或虚构时间锚点。',
        '原剧本文本如下：',
        chunk,
      ]
        .filter(Boolean)
        .join('\n\n')

      const res = await params.callLlmJson({
        action: chunks.length > 1 ? `batch-workflow.script_analysis.text_chunk_${idx + 1}` : 'batch-workflow.script_analysis.text_standardize',
        systemPrompt,
        userPrompt,
        maxTokens: 16000,
      })

      if (params.executionMeta) {
        params.executionMeta.modelKey = res.modelKey
      }

      const parsed = normalizeLlmJsonToPartialArtifact({
        raw: res.json,
        fallbackTitle: params.title || '标准化剧本',
      })
      if (parsed.beats.length === 0) {
        throw new Error('S1 文本标准化未返回有效 beats[]')
      }
      return { parsed, modelKey: res.modelKey }
    })

    let allBeats: OriginalScriptBeat[] = chunkResults.flatMap((r) => r.parsed.beats).map((beat, idx) => ({
      ...beat,
      beatIndex: idx + 1,
    }))

    // Guard against fabricated timecodes when source has none
    if (!sourceHasTimecodes) {
      allBeats = allBeats.map((beat) => {
        const rest = { ...beat }
        delete rest.explicitTiming
        delete rest.startSec
        delete rest.endSec
        delete rest.timecode
        return rest
      })
    }

    // Programmatic fidelity check: dialogue coverage
    const sourceSnippets = extractSourceDialogueSnippets(pasted)
    const coverageCheck = evaluateDialogueCoverage(sourceSnippets, allBeats)
    if (coverageCheck.coverage < 0.75 && coverageCheck.missing.length > 0 && chunks.length === 1) {
      try {
        const correctionPrompt = [
          '上一轮解析遗漏了以下原稿台词，请严格补齐到对应节拍的 `dialogueLines[]` 中（逐字保留，不得改写或续写剧情），返回完整的 S1 JSON：',
          `遗漏原句：\n${coverageCheck.missing.map((line, i) => `${i + 1}. ${line}`).join('\n')}`,
          `原剧本文本：\n${pasted}`,
        ].join('\n\n')
        const retryRes = await params.callLlmJson({
          action: 'batch-workflow.script_analysis.text_fidelity_retry',
          systemPrompt,
          userPrompt: correctionPrompt,
          maxTokens: 16000,
        })
        const retried = normalizeLlmJsonToPartialArtifact({
          raw: retryRes.json,
          fallbackTitle: params.title || '标准化剧本',
        })
        if (retried.beats.length > 0) {
          const retriedCoverage = evaluateDialogueCoverage(sourceSnippets, retried.beats)
          if (retriedCoverage.coverage > coverageCheck.coverage) {
            allBeats = retried.beats.map((b, i) => ({ ...b, beatIndex: i + 1 }))
          }
        }
      } catch {
        // Keep first-pass result if correction retry fails
      }
    }

    const first = chunkResults[0].parsed
    const characters = dedupeByName(chunkResults.flatMap((r) => r.parsed.characters))
    const locations = dedupeByName(chunkResults.flatMap((r) => r.parsed.locations))
    const props = dedupeByName(chunkResults.flatMap((r) => r.parsed.props))

    const estimatedFromBeats = allBeats.reduce((sum, b) => {
      if (typeof b.startSec === 'number' && typeof b.endSec === 'number' && b.endSec > b.startSec) {
        return sum + (b.endSec - b.startSec)
      }
      return sum + 5
    }, 0)

    const artifact: OriginalScriptArtifact = {
      sourceMode: 'pasted_script',
      title: cleanStr(params.title, first.title),
      summary: first.summary || pasted.slice(0, 140),
      ...(first.genre ? { genre: first.genre } : {}),
      estimatedDurationSec:
        params.durationTargetSec && params.durationTargetSec > 0
          ? params.durationTargetSec
          : first.estimatedDurationSec || Math.max(15, Math.round(estimatedFromBeats)),
      ...(first.hookAnalysis ? { hookAnalysis: first.hookAnalysis } : {}),
      characters:
        characters.length > 0
          ? characters
          : Array.from(
              new Set(
                allBeats
                  .flatMap((b) => b.dialogueLines || [])
                  .map((l) => l.speaker.trim())
                  .filter((s) => isNamedCharacterSpeaker(s)),
              ),
            ).map((name, idx) => ({ name, role: idx === 0 ? '主角' : '角色', traits: '' })),
      locations:
        locations.length > 0
          ? locations
          : Array.from(new Set(allBeats.map((b) => cleanStr(b.location)).filter(Boolean))).map((name) => ({
              name,
              description: `剧本地点「${name}」`,
            })),
      props,
      beats: fillMissingBeatLocations({
        sourceMode: 'pasted_script',
        title: first.title,
        summary: '',
        estimatedDurationSec: 15,
        characters: [],
        locations: [],
        props: [],
        beats: allBeats,
        fullScriptText: pasted,
      }).beats,
      // Deterministic fullScriptText: preserve original script verbatim when beats.length > 0
      fullScriptText: pasted,
      cutHints: [],
      arkFileId: null,
      arkModel: chunkResults[0]?.modelKey ?? null,
      rawAnalysisText: null,
    }

    return artifact
  } catch (err) {
    // Fallback to enhanced local rule parser only when LLM fails
    const fallback = fillMissingBeatLocations(
      buildOriginalScriptFromPastedText({
        title: params.title,
        pastedScript: pasted,
        durationTargetSec: params.durationTargetSec,
      }),
    )
    const reason = err instanceof Error ? err.message : '文本大模型解析失败'
    return {
      ...fallback,
      hookAnalysis: `已降级为本地规则解析（${reason}）`,
    }
  }
}
