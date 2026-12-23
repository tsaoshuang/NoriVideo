import { BUILTIN_SKILL_PACKAGE_FILES } from './builtin-skill-packages.generated'
import {
  fillMissingBeatLocations,
  inferLocationFromSceneHeading,
  isPseudoLocationLabel,
} from './s1-script-common'
import { compileSkillSystemPromptForLlm } from './skill-package'
import {
  buildOriginalScriptFromPastedText,
  formatPastedScriptTimecode,
  isNamedCharacterSpeaker,
  normalizeScriptDialogueLines,
  parseExplicitTimecodeRange,
  syncBeatDialogueFields,
  type OriginalScriptArtifact,
  type OriginalScriptBeat,
  type WorkflowSkillDTO,
} from './types'

export { fillMissingBeatLocations, inferLocationFromSceneHeading }

export interface S1ExecutionMeta {
  modelKey?: string | null
}

export const S1_TEXT_CHUNK_THRESHOLD_CHARS = 4000
export const S1_TEXT_CHUNK_TARGET_CHARS = 3000
export const S1_TEXT_CHUNK_CONCURRENCY = 4
export const S1_TEXT_FIDELITY_THRESHOLD = 0.85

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

export interface BuildS1TextScriptPromptOptions {
  customInstruction?: string | null
  productName?: string | null
  extraNotes?: string | null
  compileSkillPrompt?: (skill: Partial<WorkflowSkillDTO>) => string
}

function cleanStr(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback
}

function asRec(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

/**
 * Exempt fast-path: only complete JSON script imports (with valid physical locations and core entities)
 * or complete grouped-script formats (with cuts, valid timecodes, locations, dialogueLines, and props)
 * bypass the S1 LLM. Incomplete imports are routed to the S1 Skill for completion.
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
          let lastLoc = ''
          let allBeatsHaveValidLocation = true
          let allBeatsHaveContent = true

          const beats: OriginalScriptBeat[] = rawBeats.map((entry, idx) => {
            const rec = asRec(entry)
            const startRaw = Number(rec.startSec ?? rec.start_time)
            const endRaw = Number(rec.endSec ?? rec.end_time)
            const startSec = Number.isFinite(startRaw) && startRaw >= 0 ? startRaw : null
            const endSec = Number.isFinite(endRaw) && endRaw >= 0 ? endRaw : null

            const explicitLoc = cleanStr(rec.location)
            const inferredLoc = inferLocationFromSceneHeading(cleanStr(rec.sceneHeading))
            const resolvedLoc =
              explicitLoc && !isPseudoLocationLabel(explicitLoc)
                ? explicitLoc
                : inferredLoc || lastLoc
            if (!resolvedLoc || isPseudoLocationLabel(resolvedLoc)) {
              allBeatsHaveValidLocation = false
            } else {
              lastLoc = resolvedLoc
            }

            const lines = normalizeScriptDialogueLines(rec.dialogueLines ?? rec.lines, {
              dialogue: cleanStr(rec.dialogue),
              voiceover: cleanStr(rec.voiceover),
              speaker: cleanStr(rec.speaker),
            })
            const visualAction = cleanStr(rec.visualAction ?? rec.action, '')
            const dialogue = cleanStr(rec.dialogue, '')
            const voiceover = cleanStr(rec.voiceover)
            if (!visualAction && !dialogue && !voiceover && lines.length === 0) {
              allBeatsHaveContent = false
            }

            const baseBeat: OriginalScriptBeat = {
              beatIndex: idx + 1,
              ...(startSec !== null ? { startSec } : {}),
              ...(endSec !== null ? { endSec } : {}),
              ...(startSec !== null && endSec !== null ? { explicitTiming: true } : {}),
              ...(cleanStr(rec.timecode) ? { timecode: cleanStr(rec.timecode) } : {}),
              location: resolvedLoc || '主场景',
              sceneHeading: cleanStr(rec.sceneHeading, resolvedLoc || `场景 ${idx + 1}`),
              visualAction,
              dialogue,
              ...(voiceover ? { voiceover } : {}),
              ...(cleanStr(rec.sfxOrMusic) ? { sfxOrMusic: cleanStr(rec.sfxOrMusic) } : {}),
              ...(cleanStr(rec.hookNote) ? { hookNote: cleanStr(rec.hookNote) } : {}),
            }
            return lines.length > 0 ? syncBeatDialogueFields(baseBeat, lines) : baseBeat
          })

          const explicitCharacters = Array.isArray(obj.characters)
            ? obj.characters
                .map((c, idx) => {
                  const cr = asRec(c)
                  const name = cleanStr(cr.name)
                  if (!name) return null
                  return {
                    name,
                    role: cleanStr(cr.role, idx === 0 ? '主角' : '角色'),
                    traits: cleanStr(cr.traits ?? cr.persona, ''),
                    ...(cleanStr(cr.visualNote) ? { visualNote: cleanStr(cr.visualNote) } : {}),
                  }
                })
                .filter((x): x is NonNullable<typeof x> => x !== null)
            : []

          const derivedCharacters =
            explicitCharacters.length > 0
              ? explicitCharacters
              : Array.from(
                  new Set(
                    beats
                      .flatMap((b) => b.dialogueLines || [])
                      .map((l) => l.speaker.trim())
                      .filter((s) => isNamedCharacterSpeaker(s)),
                  ),
                ).map((name, idx) => ({ name, role: idx === 0 ? '主角' : '角色', traits: '' }))

          const explicitLocations = Array.isArray(obj.locations)
            ? obj.locations
                .map((l) => {
                  const lr = asRec(l)
                  const name = cleanStr(lr.name)
                  if (!name || isPseudoLocationLabel(name)) return null
                  return { name, description: cleanStr(lr.description, '') }
                })
                .filter((x): x is NonNullable<typeof x> => x !== null)
            : []

          const derivedLocations =
            explicitLocations.length > 0
              ? explicitLocations
              : Array.from(
                  new Set(
                    beats
                      .map((b) => cleanStr(b.location))
                      .filter((loc) => Boolean(loc) && !isPseudoLocationLabel(loc)),
                  ),
                ).map((name) => ({ name, description: `剧本地点「${name}」` }))

          const props = Array.isArray(obj.props)
            ? obj.props
                .map((p, idx) => {
                  const pr = asRec(p)
                  return { name: cleanStr(pr.name, `道具${idx + 1}`), description: cleanStr(pr.description, '') }
                })
                .filter((p) => Boolean(p.name))
            : []

          const hasCoreEntities =
            derivedLocations.length > 0 &&
            (derivedCharacters.length > 0 || props.length > 0 || explicitLocations.length > 0)

          if (!allBeatsHaveValidLocation || !allBeatsHaveContent || !hasCoreEntities) {
            return null
          }

          const title = cleanStr(obj.title, cleanStr(params.title, '导入标准剧本'))
          const est = Number(obj.estimatedDurationSec)
          return fillMissingBeatLocations({
            sourceMode: 'pasted_script',
            title,
            summary: cleanStr(obj.summary, title),
            ...(cleanStr(obj.genre) ? { genre: cleanStr(obj.genre) } : {}),
            estimatedDurationSec: Number.isFinite(est) && est > 0 ? est : Math.max(15, beats.length * 6),
            ...(cleanStr(obj.hookAnalysis) ? { hookAnalysis: cleanStr(obj.hookAnalysis) } : {}),
            characters: derivedCharacters,
            locations: derivedLocations,
            props,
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
    let lastLoc = parsed.locations.find((l) => !isPseudoLocationLabel(l.name))?.name || ''
    let allBeatsValid = true
    const enrichedBeats = parsed.beats.map((b) => {
      const existingLoc = cleanStr(b.location)
      const inferredLoc = inferLocationFromSceneHeading(b.sceneHeading)
      const resolvedLoc =
        existingLoc && !isPseudoLocationLabel(existingLoc)
          ? existingLoc
          : inferredLoc || lastLoc
      if (!resolvedLoc || isPseudoLocationLabel(resolvedLoc)) {
        allBeatsValid = false
      } else {
        lastLoc = resolvedLoc
      }

      const lines = normalizeScriptDialogueLines(b.dialogueLines, {
        dialogue: b.dialogue,
        voiceover: b.voiceover,
      })
      const hasSpeech = Boolean(cleanStr(b.dialogue) || cleanStr(b.voiceover))
      if (hasSpeech && lines.length === 0) {
        allBeatsValid = false
      }

      const base: OriginalScriptBeat = {
        ...b,
        ...(resolvedLoc ? { location: resolvedLoc } : {}),
      }
      return lines.length > 0 ? syncBeatDialogueFields(base, lines) : base
    })

    const hasLocations =
      parsed.locations.some((l) => !isPseudoLocationLabel(l.name)) ||
      enrichedBeats.every((b) => Boolean(b.location) && !isPseudoLocationLabel(b.location))
    const hasProps = parsed.props.length > 0
    const anySpeech = enrichedBeats.some((b) => (b.dialogueLines?.length || 0) > 0)
    const hasCharacters = !anySpeech || parsed.characters.length > 0

    // Do not bypass S1 if beat locations, dialogueLines, or props are incomplete/hardcoded empty.
    if (allBeatsValid && hasLocations && hasCharacters && hasProps) {
      return fillMissingBeatLocations({
        ...parsed,
        beats: enrichedBeats,
      })
    }
  }
  return null
}

function buildBuiltinFallbackS1Skill(): Partial<WorkflowSkillDTO> {
  const pkgFiles = BUILTIN_SKILL_PACKAGE_FILES['sa-commerce-viral-deconstruct'] || {}
  return {
    slug: 'sa-commerce-viral-deconstruct',
    name: 'S1-视频剧本分析与台词说话人校正',
    track: 'short_drama_commerce',
    stage: 'script_analysis',
    version: 2,
    systemPrompt: '',
    skillPackage: {
      dirName: 'sa-commerce-viral-deconstruct',
      frontmatter: {
        name: 'S1-视频剧本分析与台词说话人校正',
        description: '忠实拆解原视频或剧本文本的镜头节拍、人物/场景/物品与逐字台词',
        slug: 'sa-commerce-viral-deconstruct',
        stage: 'script_analysis',
        track: 'short_drama_commerce',
        version: 2,
        executionMode: 'inline',
      },
      instructions: '',
      skillMd: pkgFiles['SKILL.md'] || '',
      files: pkgFiles,
    },
  }
}

function adaptSkillPromptForTextMode(rawPrompt: string): string {
  return rawPrompt
    .replace(/1\.\s*明确同步说话口型和真实声源。\s*\n?/g, '1. 文本剧本中明确标注的说话人前缀、动作归属与引号归属。\n')
    .replace(/5\.\s*景别、画面占比、动作幅度和单独嘴部微动作。\s*\n?/g, '')
    .replace(/镜头拍到的人不一定是说话人。[\s\S]*?不能单独证明正在说话。\s*\n?/g, '')
    .trim()
}

/**
 * Builds the S1 text-script standardization system prompt by compiling the currently
 * selected S1 Skill (`SKILL.md`, custom `systemPrompt`, `fewShotExamples`, `qcRules.checklist`,
 * `outputSchema`, and `references/*`) in inline mode, adapting video-only cues for text input,
 * and enforcing strict fidelity, physical `location`, and timecode conservation rules.
 */
export function buildS1TextScriptSystemPrompt(
  skill?: Partial<WorkflowSkillDTO> | null,
  options: BuildS1TextScriptPromptOptions = {},
): string {
  const builtinFiles = BUILTIN_SKILL_PACKAGE_FILES['sa-commerce-viral-deconstruct'] || {}
  const targetSkill: Partial<WorkflowSkillDTO> =
    skill && (skill.slug || skill.systemPrompt || skill.skillPackage)
      ? skill
      : buildBuiltinFallbackS1Skill()

  let compiledSkillPrompt = ''
  if (options.compileSkillPrompt) {
    compiledSkillPrompt = options.compileSkillPrompt(targetSkill)
  } else if (targetSkill.executionSource === 'system_prompt' && !targetSkill.skillPackage) {
    const sections: string[] = [cleanStr(targetSkill.systemPrompt)]
    const checklist = Array.isArray(targetSkill.qcRules?.checklist)
      ? targetSkill.qcRules.checklist.map((entry) => cleanStr(entry)).filter(Boolean)
      : []
    if (checklist.length > 0) {
      sections.push(`---\n质量自查清单（请在输出前逐项确认）：\n${checklist.map((item, idx) => `${idx + 1}. ${item}`).join('\n')}`)
    }
    if (targetSkill.fewShotExamples && targetSkill.fewShotExamples.length > 0) {
      const examplesBlock = targetSkill.fewShotExamples
        .map((ex, idx) => `### 示例 ${idx + 1}：${ex.title}\n输入：${ex.input}\n输出：\n${ex.output}`)
        .join('\n\n')
      sections.push(`---\n参考高质量范例：\n${examplesBlock}`)
    }
    compiledSkillPrompt = sections.filter(Boolean).join('\n\n')
  } else {
    compiledSkillPrompt = compileSkillSystemPromptForLlm(
      {
        slug: targetSkill.slug || 'sa-commerce-viral-deconstruct',
        name: targetSkill.name || 'S1-剧本分析',
        track: targetSkill.track || 'short_drama_commerce',
        stage: targetSkill.stage || 'script_analysis',
        version: targetSkill.version ?? 1,
        description: targetSkill.description ?? null,
        systemPrompt: targetSkill.systemPrompt || '',
        fewShotExamples: targetSkill.fewShotExamples ?? [],
        outputSchema: targetSkill.outputSchema ?? null,
        qcRules: targetSkill.qcRules ?? null,
        modelPreferences: targetSkill.modelPreferences ?? null,
        skillPackage: targetSkill.skillPackage ?? null,
      },
      { mode: 'inline' },
    )
  }

  const adaptedSkillPrompt = adaptSkillPromptForTextMode(compiledSkillPrompt)

  const schemaFromPkg = targetSkill.skillPackage?.files?.['assets/output-schema.json']
  const schemaText =
    schemaFromPkg ||
    (targetSkill.outputSchema && Object.keys(targetSkill.outputSchema).length > 0
      ? JSON.stringify(targetSkill.outputSchema, null, 2)
      : builtinFiles['assets/output-schema.json'] || '')

  const needsSchemaSection = Boolean(schemaText) && !adaptedSkillPrompt.includes('"beats"')

  const extraGuidance = [
    options.customInstruction ? `额外导演关注点：${options.customInstruction}` : '',
    options.productName ? `关联商品/主题线索：${options.productName}` : '',
    options.extraNotes ? `补充背景备注：${options.extraNotes}` : '',
  ]
    .filter(Boolean)
    .join('\n')

  return [
    adaptedSkillPrompt,
    '',
    '## 文本剧本模式适配说明（S1 文本标准化）',
    '当前输入为文字剧本、小说体分场稿或口播稿（非视频画面）：请忽略纯视频抽帧、说话口型同步、景别占画面比等仅适用于视频画面的约束，依据文本中的说话人标注、动作描写、引号归属与上下文逻辑完成拆解。',
    '只输出一个合法 JSON 对象。严禁输出 Markdown、代码围栏、前言或解释。',
    '1. **严格忠实原稿（禁止擅自改写/续写）**：',
    '   - 严禁续写剧情、严禁补造原稿不存在的人物/道具/事件、严禁润色或改写原台词。',
    '   - `dialogueLines[].text` 必须逐字保留原台词，不得合并删除或改写成摘要。',
    '   - `sourceMode` 固定为 `"pasted_script"`。',
    '2. **强制真实物理地点 `location`**：',
    '   - 每条 `beats[]` 必须填写 `location`（真实物理地点名称，如「出租屋」「医院走廊」「公司茶水间」）。',
    '   - 严禁将 `location` 或 `sceneHeading` 写为「段落 1」「段落 2」「片段 N」「场景 1」「未知」或空串；无新场头标记的连续动作/对白节拍继承上一场真实物理地点。',
    '   - `sceneHeading` 写规范场头（如「第一场｜夜晚·出租屋」）。',
    '3. **时间码守恒规则**：',
    '   - 若原稿自带明确时间码（如 `00:00-00:18`），100% 保留 `startSec`、`endSec`、`timecode` 并设置 `explicitTiming: true`。',
    '   - 若原稿无时间码，严禁编造虚构时间锚点，省略 `startSec`/`endSec` 与 `explicitTiming`。',
    '4. **资产完整提取**：',
    '   - `characters[]`：仅提取实际出场人物，包含 `name`、`role`、`traits`、`visualNote`（外貌/服化道线索）。旁白/画外音/内心独白/说话人未明不得创建为人物资产。',
    '   - `locations[]`：提取实际出现的独立物理空间及静态视觉描述。',
    '   - `props[]`：提取被拿取、使用、展示或推动剧情的关键道具。',
    needsSchemaSection ? '' : '',
    needsSchemaSection ? '## 输出 JSON Schema 契约（每条 beat 必须包含 `location` 字符串字段）' : '',
    needsSchemaSection ? schemaText : '',
    extraGuidance ? `## 本次任务补充指令\n${extraGuidance}` : '',
  ]
    .filter(Boolean)
    .join('\n')
}

const SCENE_SPLIT_HEADING_RE =
  /^(?:#{1,6}\s*|【|\[)?(?:第\s*[0-9一二三四五六七八九十百千零两]+\s*[场幕镜集段拍]|场景\s*\d+|场次\s*\d+|Scene\s*\d+|Act\s*\d+|Part\s*\d+)/i

const SPEAKER_LINE_RE =
  /^([^\s:：，。！？、()（）[\]【】「」"“]{1,14})(?:\s*[（(][^）)]{1,24}[）)])?\s*[:：]\s*(.+)$/

const META_KEY_RE =
  /^(?:片名|剧名|标题|题材|类型|风格|画风|时长|集数|字数|场景|场次|地点|时间|时间码|画面|动作|画面描述|景别|运镜|音效|配乐|字幕|花字|备注|说明|简介|大纲)$/i

/**
 * Splits a long script (> 4,000 chars) along scene headings, blank lines, or
 * sentence boundaries (for headingless dense prose) into ~2,500-3,500 char chunks.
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

  // Further split oversized blocks (e.g. headingless novel prose without blank lines)
  const boundedBlocks: string[] = []
  const maxBlockChars = targetChars + 500
  for (const block of blocks) {
    if (block.length <= maxBlockChars) {
      boundedBlocks.push(block)
      continue
    }
    const subLines = block.split('\n')
    let subCurrent = ''
    for (const sl of subLines) {
      if (sl.length > maxBlockChars) {
        if (subCurrent) {
          boundedBlocks.push(subCurrent.trim())
          subCurrent = ''
        }
        // Split dense single-line paragraph by sentence punctuation
        const sentences = sl.split(/(?<=[。！？!?])\s*/)
        for (const sent of sentences) {
          if (!sent) continue
          if (subCurrent.length + sent.length > targetChars && subCurrent) {
            boundedBlocks.push(subCurrent.trim())
            subCurrent = sent
          } else {
            subCurrent += sent
          }
        }
        continue
      }
      if (subCurrent && subCurrent.length + sl.length + 1 > targetChars) {
        boundedBlocks.push(subCurrent.trim())
        subCurrent = sl
      } else {
        subCurrent = subCurrent ? `${subCurrent}\n${sl}` : sl
      }
    }
    if (subCurrent.trim()) boundedBlocks.push(subCurrent.trim())
  }

  const chunks: string[] = []
  let current = ''
  for (const block of boundedBlocks) {
    if (!current) {
      current = block
      continue
    }
    if (current.length + block.length + 2 <= maxBlockChars) {
      current = `${current}\n\n${block}`
    } else {
      chunks.push(current)
      current = block
    }
  }
  if (current) chunks.push(current)

  return chunks.length > 0 ? chunks : [normalized]
}

function extractChunkTrailingContext(prevChunks: readonly string[]): {
  lastLocationHint: string
  speakers: string[]
} {
  let lastLocationHint = ''
  const speakers = new Set<string>()

  for (const chunk of prevChunks) {
    for (const rawLine of chunk.split('\n')) {
      const line = rawLine.trim()
      if (!line) continue
      if (SCENE_SPLIT_HEADING_RE.test(line)) {
        const loc = inferLocationFromSceneHeading(line)
        if (loc) lastLocationHint = loc
      }
      const sp = line.match(SPEAKER_LINE_RE)
      if (sp && !META_KEY_RE.test(sp[1]) && isNamedCharacterSpeaker(sp[1])) {
        speakers.add(sp[1].trim())
      }
    }
  }

  return {
    lastLocationHint,
    speakers: Array.from(speakers).slice(0, 12),
  }
}

/**
 * Rejoins Word/PDF hard-wrapped lines into logical sentences while preserving
 * scene headings, speaker prefixes, and metadata lines.
 */
function joinWrappedLines(rawText: string): string[] {
  const rawLines = rawText.replace(/\r\n?/g, '\n').split('\n')
  const logical: string[] = []
  const endsSentenceRe = /[。！？!?"”」』…：:]\s*$/

  for (const raw of rawLines) {
    const line = raw.trim()
    if (!line) continue
    if (
      logical.length > 0 &&
      !SCENE_SPLIT_HEADING_RE.test(logical[logical.length - 1]) &&
      !SCENE_SPLIT_HEADING_RE.test(line) &&
      !SPEAKER_LINE_RE.test(line) &&
      !/^[—\-]{1,2}\s*\S/.test(line) &&
      !endsSentenceRe.test(logical[logical.length - 1])
    ) {
      logical[logical.length - 1] = `${logical[logical.length - 1]}${line}`
    } else {
      logical.push(line)
    }
  }
  return logical
}

function normalizeTextForComparison(text: string): string {
  return text.replace(/[\s“”"'‘’《》【】()（）「」『』，。！？、,.!?;:：；\-—…·]/g, '').toLowerCase()
}

/**
 * Extracts likely dialogue snippets from raw script text (including quoted speech,
 * `Speaker: dialogue`, Word-wrapped lines, and unquoted novel-style dialogue)
 * for programmatic fidelity verification.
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

  const logicalLines = joinWrappedLines(rawText)
  for (const line of logicalLines) {
    // Quoted speech
    for (const m of line.matchAll(/[“"「『]([^”"」』]{3,160})[”"」』]/g)) {
      pushSnippet(m[1])
    }
    // Speaker: dialogue pattern (exclude metadata keys)
    const speakerMatch = line.match(SPEAKER_LINE_RE)
    if (speakerMatch) {
      const key = speakerMatch[1]
      const val = speakerMatch[2].trim()
      if (
        !META_KEY_RE.test(key) &&
        !/^(?:[（(【]?\s*(?:无|无台词|无对白|静默|留白)\s*[）)】]?|[-—]+)$/.test(val)
      ) {
        pushSnippet(val)
        continue
      }
    }
    // Unquoted novel-style speech: "张三冷笑一声：/说道，..." or "——..."
    const novelMatch = line.match(
      /^([^\s，。！？；：]{1,10}?)(?:说道?|问道?|喊道?|叫道?|冷笑道?|低声道?|柔声道?|怒道?|笑道?|叹道?|开口道?|回答道?|嘟囔道?|自语道?)[，,：:]\s*(.{3,160})$/,
    )
    if (novelMatch && !/[“"「『]/.test(novelMatch[2])) {
      pushSnippet(novelMatch[2])
      continue
    }
    const dashDialogue = line.match(/^[—\-]{1,2}\s*([^—\-].{2,160})$/)
    if (dashDialogue && !SCENE_SPLIT_HEADING_RE.test(line)) {
      pushSnippet(dashDialogue[1])
    }
  }
  return snippets
}

/**
 * Extracts key non-dialogue narrative / action / voiceover sentences from raw script text
 * so fidelity checks also catch omitted plot actions or narration.
 */
export function extractSourceNarrativeSnippets(rawText: string): string[] {
  const dialogueSet = new Set(extractSourceDialogueSnippets(rawText).map((s) => normalizeTextForComparison(s)))
  const snippets: string[] = []
  const seen = new Set<string>()
  const logicalLines = joinWrappedLines(rawText)

  for (const line of logicalLines) {
    if (SCENE_SPLIT_HEADING_RE.test(line)) continue
    if (/^[-*_=─━═—·\s]+$/.test(line)) continue
    if (parseExplicitTimecodeRange(line) !== null && line.length < 40) continue

    const speakerMatch = line.match(SPEAKER_LINE_RE)
    if (speakerMatch) {
      const key = speakerMatch[1]
      const val = speakerMatch[2].trim()
      if (/^(?:画面|动作|场景与动作|旁白|画外音|内心独白)$/i.test(key) && val.length >= 6) {
        const norm = normalizeTextForComparison(val)
        if (norm.length >= 6 && !seen.has(norm) && !dialogueSet.has(norm)) {
          seen.add(norm)
          snippets.push(val)
        }
      }
      continue
    }

    // Split narrative paragraph into sentences >= 6 normalized chars
    for (const part of line.split(/(?<=[。！？!?])\s*/)) {
      const trimmed = part.trim()
      const norm = normalizeTextForComparison(trimmed)
      if (norm.length < 6 || seen.has(norm) || dialogueSet.has(norm)) continue
      seen.add(norm)
      snippets.push(trimmed)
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

export function evaluateNarrativeCoverage(
  narrativeSnippets: readonly string[],
  beats: readonly OriginalScriptBeat[],
): { coverage: number; missing: string[] } {
  if (narrativeSnippets.length === 0) return { coverage: 1, missing: [] }
  const combinedNorm = normalizeTextForComparison(
    beats
      .map((b) =>
        [b.visualAction, b.voiceover, b.dialogue, ...(b.dialogueLines || []).map((l) => l.text)]
          .filter(Boolean)
          .join(' '),
      )
      .join(' '),
  )
  const missing: string[] = []
  let coveredChars = 0
  let totalChars = 0
  for (const snippet of narrativeSnippets) {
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

export interface SourceTimecodeAnalysis {
  mode: 'none' | 'partial' | 'global'
  ranges: Array<{ startSec: number; endSec: number }>
}

/**
 * Distinguishes whether the source script has no timecodes (`none`),
 * only partial/local timecodes (`partial`), or global timecodes (`global`),
 * preventing partial timecodes from triggering either full stripping or fabricated timestamps.
 */
export function analyzeSourceTimecodes(rawText: string): SourceTimecodeAnalysis {
  const lines = rawText.replace(/\r\n?/g, '\n').split('\n').map((l) => l.trim()).filter(Boolean)
  const ranges: Array<{ startSec: number; endSec: number }> = []
  let sceneOrBeatLines = 0

  for (const line of lines) {
    const range = parseExplicitTimecodeRange(line)
    if (range) ranges.push(range)
    if (SCENE_SPLIT_HEADING_RE.test(line) || range) {
      sceneOrBeatLines += 1
    }
  }

  if (ranges.length === 0) {
    return { mode: 'none', ranges: [] }
  }
  if (ranges.length >= 2 && (sceneOrBeatLines === 0 || ranges.length / sceneOrBeatLines >= 0.6)) {
    return { mode: 'global', ranges }
  }
  // Single timecode or sparse timecodes among multiple scenes -> partial
  if (sceneOrBeatLines >= 2 && ranges.length < sceneOrBeatLines) {
    return { mode: 'partial', ranges }
  }
  return { mode: ranges.length === 1 && lines.length > 4 ? 'partial' : 'global', ranges }
}

export function hasExplicitSourceTimecodes(rawText: string): boolean {
  return analyzeSourceTimecodes(rawText).mode !== 'none'
}

function stripTimecodeFromBeat(beat: OriginalScriptBeat): OriginalScriptBeat {
  const rest = { ...beat }
  delete rest.explicitTiming
  delete rest.startSec
  delete rest.endSec
  delete rest.timecode
  return rest
}

function beatMatchesSourceRange(
  beat: OriginalScriptBeat,
  ranges: readonly { startSec: number; endSec: number }[],
): boolean {
  if (typeof beat.startSec !== 'number' || typeof beat.endSec !== 'number') return false
  return ranges.some(
    (r) => Math.abs(beat.startSec! - r.startSec) <= 1 && Math.abs(beat.endSec! - r.endSec) <= 1,
  )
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
      rawLoc && !isPseudoLocationLabel(rawLoc)
        ? rawLoc
        : inferLocationFromSceneHeading(rawHeading) || lastLocation || '主场景'
    if (!isPseudoLocationLabel(cleanedLoc)) {
      lastLocation = cleanedLoc
    }

    const sceneHeading =
      rawHeading && !isPseudoLocationLabel(rawHeading) ? rawHeading : cleanedLoc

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
 * via the S1 text-standardization LLM pipeline using the selected S1 Skill, with per-chunk
 * programmatic fidelity verification and deterministic fallback on LLM failures.
 */
export async function standardizePastedScriptWithLlm(params: {
  pastedScript: string
  title?: string
  durationTargetSec?: number
  skill?: Partial<WorkflowSkillDTO> | null
  customInstruction?: string | null
  productName?: string | null
  extraNotes?: string | null
  compileSkillPrompt?: (skill: Partial<WorkflowSkillDTO>) => string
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

  const systemPrompt = buildS1TextScriptSystemPrompt(params.skill, {
    customInstruction: params.customInstruction,
    productName: params.productName,
    extraNotes: params.extraNotes,
    compileSkillPrompt: params.compileSkillPrompt,
  })
  const chunks = splitScriptTextIntoChunks(pasted)
  const timecodeAnalysis = analyzeSourceTimecodes(pasted)

  try {
    const chunkResults = await runWithConcurrency(chunks, S1_TEXT_CHUNK_CONCURRENCY, async (chunk, idx) => {
      const prevCtx = idx > 0 ? extractChunkTrailingContext(chunks.slice(0, idx)) : null
      const contextHint =
        prevCtx && (prevCtx.lastLocationHint || prevCtx.speakers.length > 0)
          ? [
              '【前文连续性上下文】',
              prevCtx.lastLocationHint ? `- 前文末尾物理地点参考（若本段开头无新场头请继承）：${prevCtx.lastLocationHint}` : '',
              prevCtx.speakers.length > 0 ? `- 前文已出场人物（请保持人名一致，勿漂移改名）：${prevCtx.speakers.join('、')}` : '',
            ]
              .filter(Boolean)
              .join('\n')
          : ''

      const timecodeHint =
        timecodeAnalysis.mode === 'global'
          ? '注意：原稿包含时间码，请严格保留每条时间码（startSec/endSec/timecode）并标 explicitTiming: true。'
          : timecodeAnalysis.mode === 'partial'
            ? '注意：原稿仅局部段落包含时间码，请仅保留原稿明确写出的时间码；无时间码节拍严禁编造 startSec/endSec。'
            : '注意：原稿无时间码，严禁编造 startSec/endSec 或虚构时间锚点。'

      const userPrompt = [
        params.title ? `剧名/标题参考：${params.title}` : '',
        chunks.length > 1 ? `当前为第 ${idx + 1}/${chunks.length} 段（请仅解析本段内容，严禁续写或重复前段）。` : '',
        contextHint,
        timecodeHint,
        '原剧本文本如下：',
        chunk,
      ]
        .filter(Boolean)
        .join('\n\n')

      const res = await params.callLlmJson({
        action:
          chunks.length > 1
            ? `batch-workflow.script_analysis.text_chunk_${idx + 1}`
            : 'batch-workflow.script_analysis.text_standardize',
        systemPrompt,
        userPrompt,
        maxTokens: 16000,
      })

      if (params.executionMeta) {
        params.executionMeta.modelKey = res.modelKey
      }

      let parsed = normalizeLlmJsonToPartialArtifact({
        raw: res.json,
        fallbackTitle: params.title || '标准化剧本',
      })
      if (parsed.beats.length === 0) {
        throw new Error('S1 文本标准化未返回有效 beats[]')
      }

      // Per-chunk programmatic fidelity check (dialogue + key narrative/action sentences)
      const chunkDialogueSnippets = extractSourceDialogueSnippets(chunk)
      const chunkNarrativeSnippets = extractSourceNarrativeSnippets(chunk)
      const dlgCov = evaluateDialogueCoverage(chunkDialogueSnippets, parsed.beats)
      const narCov = evaluateNarrativeCoverage(chunkNarrativeSnippets, parsed.beats)
      const needsDialogueRetry =
        chunkDialogueSnippets.length > 0 && dlgCov.coverage < S1_TEXT_FIDELITY_THRESHOLD && dlgCov.missing.length > 0
      const needsNarrativeRetry =
        chunkNarrativeSnippets.length > 0 && narCov.coverage < S1_TEXT_FIDELITY_THRESHOLD && narCov.missing.length > 0

      if (needsDialogueRetry || needsNarrativeRetry) {
        try {
          const correctionPrompt = [
            '上一轮解析遗漏了以下原稿台词或关键动作/叙事内容，请严格补齐到对应节拍中（逐字保留台词，不得改写或续写剧情），返回完整的 S1 JSON：',
            dlgCov.missing.length > 0
              ? `遗漏原稿台词：\n${dlgCov.missing.map((line, i) => `${i + 1}. ${line}`).join('\n')}`
              : '',
            narCov.missing.length > 0
              ? `遗漏关键动作/叙事：\n${narCov.missing.map((line, i) => `${i + 1}. ${line}`).join('\n')}`
              : '',
            `原剧本文本：\n${chunk}`,
          ]
            .filter(Boolean)
            .join('\n\n')

          const retryRes = await params.callLlmJson({
            action:
              chunks.length > 1
                ? `batch-workflow.script_analysis.text_chunk_${idx + 1}_fidelity_retry`
                : 'batch-workflow.script_analysis.text_fidelity_retry',
            systemPrompt,
            userPrompt: correctionPrompt,
            maxTokens: 16000,
          })
          const retried = normalizeLlmJsonToPartialArtifact({
            raw: retryRes.json,
            fallbackTitle: params.title || '标准化剧本',
          })
          if (retried.beats.length > 0) {
            const retriedDlgCov = evaluateDialogueCoverage(chunkDialogueSnippets, retried.beats)
            const retriedNarCov = evaluateNarrativeCoverage(chunkNarrativeSnippets, retried.beats)
            const prevScore = dlgCov.coverage + narCov.coverage
            const nextScore = retriedDlgCov.coverage + retriedNarCov.coverage
            if (nextScore > prevScore) {
              parsed = retried
            }
          }
        } catch {
          // Keep first-pass result if correction retry fails
        }
      }

      return { parsed, modelKey: res.modelKey }
    })

    let allBeats: OriginalScriptBeat[] = chunkResults.flatMap((r) => r.parsed.beats).map((beat, idx) => ({
      ...beat,
      beatIndex: idx + 1,
    }))

    // Guard against fabricated timecodes when source has none or only partial timecodes
    if (timecodeAnalysis.mode === 'none') {
      allBeats = allBeats.map(stripTimecodeFromBeat)
    } else if (timecodeAnalysis.mode === 'partial') {
      allBeats = allBeats.map((beat) =>
        beatMatchesSourceRange(beat, timecodeAnalysis.ranges) ? beat : stripTimecodeFromBeat(beat),
      )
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

    const hasExplicitTimecodeBeats = allBeats.some(
      (b) => typeof b.startSec === 'number' && typeof b.endSec === 'number' && b.endSec > b.startSec,
    )

    const normalizedLocationsArtifact = fillMissingBeatLocations({
      sourceMode: 'pasted_script',
      title: cleanStr(params.title, first.title),
      summary: first.summary || pasted.slice(0, 140),
      ...(first.genre ? { genre: first.genre } : {}),
      estimatedDurationSec:
        params.durationTargetSec && params.durationTargetSec > 0
          ? params.durationTargetSec
          : (chunks.length > 1 || hasExplicitTimecodeBeats) && estimatedFromBeats > 0
            ? Math.max(15, Math.round(estimatedFromBeats))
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
      locations,
      props,
      beats: allBeats,
      // Deterministic fullScriptText: preserve original script verbatim
      fullScriptText: pasted,
      cutHints: [],
      arkFileId: null,
      arkModel: chunkResults[0]?.modelKey ?? null,
      rawAnalysisText: null,
    })

    return normalizedLocationsArtifact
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
      arkModel: null,
      hookAnalysis: `已降级为本地规则解析（${reason}）`,
    }
  }
}
