import type {
  OriginalScriptArtifact,
  RewrittenScriptArtifact,
  StoryboardArtifact,
  WorkflowQcReport,
  WorkflowQcViolation,
  WorkflowSkillQcRules,
  WorkflowStage,
} from './types'

export const WORKFLOW_STAGE_TIMEOUT_MS = 10 * 60 * 1000
export const WORKFLOW_LONG_VIDEO_STAGE_TIMEOUT_MS = 30 * 60 * 1000
export const WORKFLOW_MAX_SHOTS = 300

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === undefined || value === null) return ''
  try {
    return JSON.stringify(value)
  } catch {
    return ''
  }
}

function isPositiveFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function add(violations: WorkflowQcViolation[], rule: string, message: string, path: string) {
  violations.push({ rule, message, path })
}

export function assertStrictWorkflowArtifact(stage: WorkflowStage, raw: unknown, availableAssetIds?: readonly string[]): void {
  const record = asRecord(raw)
  if (stage === 'script_rewrite') {
    const scenes = record.scenes
    if (!Array.isArray(scenes) || scenes.length === 0) {
      throw new Error('S2 输出缺少非空 scenes，可能已被截断。')
    }
    if (scenes.length > WORKFLOW_MAX_SHOTS) throw new Error(`S2 场景数超过上限 ${WORKFLOW_MAX_SHOTS}。`)
    const ids = new Set<number>()
    scenes.forEach((entry, index) => {
      const scene = asRecord(entry)
      for (const key of ['sceneIndex', 'location', 'beat', 'visualAction', 'durationSec'] as const) {
        if (scene[key] === undefined || scene[key] === null || scene[key] === '') {
          throw new Error(`S2 场景 ${index + 1} 缺少 ${key}，可能已被截断。`)
        }
      }
      if (!isPositiveFinite(scene.durationSec)) throw new Error(`S2 场景 ${index + 1} 的 durationSec 非法。`)
      const sceneIndex = Number(scene.sceneIndex)
      if (ids.has(sceneIndex)) throw new Error(`S2 sceneIndex 重复：${sceneIndex}。`)
      ids.add(sceneIndex)
    })
  }

  if (stage === 'asset_extraction') {
    const items = record.items
    if (!Array.isArray(items) || items.length === 0) throw new Error('S3 输出缺少非空 items。')
    const ids = new Set<string>()
    items.forEach((entry, index) => {
      const item = asRecord(entry)
      for (const key of ['id', 'kind', 'name', 'imagePrompt'] as const) {
        if (typeof item[key] !== 'string' || !String(item[key]).trim()) {
          throw new Error(`S3 资产 ${index + 1} 缺少 ${key}，可能已被截断。`)
        }
      }
      if (ids.has(item.id as string)) throw new Error(`S3 资产 ID 重复：${String(item.id)}。`)
      ids.add(item.id as string)
    })
  }

  if (stage === 'storyboard') {
    const shots = record.shots
    if (!Array.isArray(shots) || shots.length === 0) {
      throw new Error('S4 输出缺少非空 shots，可能已被截断。')
    }
    if (shots.length > WORKFLOW_MAX_SHOTS) throw new Error(`S4 镜头数超过上限 ${WORKFLOW_MAX_SHOTS}。`)
    const ids = new Set<string>()
    const hasAssetWhitelist = Array.isArray(availableAssetIds)
    const assets = new Set((availableAssetIds || []).map((id) => id.trim()).filter(Boolean))
    shots.forEach((entry, index) => {
      const shot = asRecord(entry)
      for (const key of ['shotId', 'videoPrompt'] as const) {
        if (typeof shot[key] !== 'string' || !String(shot[key]).trim()) {
          throw new Error(`S4 镜头 ${index + 1} 缺少 ${key}，可能已被截断。`)
        }
      }
      if (!isPositiveFinite(shot.durationSec)) throw new Error(`S4 镜头 ${index + 1} 的 durationSec 非法。`)
      if (shot.referencedAssetIds === undefined || shot.referencedAssetIds === null) {
        if (!Object.isFrozen(shot)) shot.referencedAssetIds = []
      } else if (!Array.isArray(shot.referencedAssetIds)) {
        throw new Error(`S4 镜头 ${index + 1} 引用了非法资产（referencedAssetIds 须为数组）。`)
      } else {
        for (const id of shot.referencedAssetIds) {
          if (typeof id !== 'string' || !id.trim()) {
            throw new Error(`S4 镜头 ${index + 1} 引用了非法资产。`)
          }
          const trimmedId = id.trim()
          if (hasAssetWhitelist && !assets.has(trimmedId)) {
            throw new Error(`S4 镜头 ${index + 1} 引用了非法资产：${trimmedId}。`)
          }
        }
      }
      if (ids.has(shot.shotId as string)) throw new Error(`S4 shotId 重复：${String(shot.shotId)}。`)
      ids.add(shot.shotId as string)
    })
  }
}

export function assertNormalizedWorkflowArtifact(
  stage: WorkflowStage,
  artifact: unknown,
  knownAssetIds?: readonly string[],
  options?: { allowEmptyShots?: boolean },
): void {
  const record = asRecord(artifact)
  if (stage === 'script_rewrite') {
    const scenes = record.scenes
    if (!Array.isArray(scenes) || scenes.length === 0) throw new Error('S2 规范化结果缺少非空 scenes。')
    const ids = new Set<number>()
    for (const entry of scenes) {
      const scene = asRecord(entry)
      if (!isPositiveFinite(scene.durationSec) || typeof scene.visualAction !== 'string') {
        throw new Error('S2 规范化结果含不完整场景。')
      }
      const id = Number(scene.sceneIndex)
      if (ids.has(id)) throw new Error(`S2 sceneIndex 重复：${id}。`)
      ids.add(id)
    }
  }
  if (stage === 'asset_extraction') {
    const items = record.items
    if (!Array.isArray(items) || items.length === 0) throw new Error('S3 规范化结果缺少非空 items。')
    const ids = new Set<string>()
    for (const entry of items) {
      const id = asRecord(entry).id
      if (typeof id !== 'string' || !id || ids.has(id)) throw new Error('S3 资产 ID 缺失或重复。')
      ids.add(id)
    }
  }
  if (stage === 'storyboard') {
    const shots = record.shots
    if (!Array.isArray(shots)) throw new Error('S4 规范化结果缺少非空 shots。')
    if (shots.length === 0) {
      if (options?.allowEmptyShots) return
      throw new Error('S4 规范化结果缺少非空 shots。')
    }
    if (shots.length > WORKFLOW_MAX_SHOTS) throw new Error(`S4 镜头数超过上限 ${WORKFLOW_MAX_SHOTS}。`)
    const known = new Set((knownAssetIds || []).map((id) => id.trim()).filter(Boolean))
    const ids = new Set<string>()
    shots.forEach((entry, index) => {
      const shot = asRecord(entry)
      const id = shot.shotId
      if (typeof id !== 'string' || !id || ids.has(id)) throw new Error(`S4 镜头 ${index + 1} ID 缺失或重复。`)
      ids.add(id)
      if (!isPositiveFinite(shot.durationSec)) throw new Error(`S4 镜头 ${index + 1} 时长非法。`)
      if (shot.referencedAssetIds === undefined || shot.referencedAssetIds === null) {
        if (!Object.isFrozen(shot)) shot.referencedAssetIds = []
      }
      const refs = shot.referencedAssetIds
      if (!Array.isArray(refs) || refs.some((ref) => typeof ref !== 'string' || !ref.trim() || !known.has(ref.trim()))) {
        throw new Error(`S4 镜头 ${index + 1} 引用了不存在的资产。`)
      }
    })
  }
}

/**
 * Verifies that S4 storyboard generation neither truncated at the LLM token limit
 * nor silently dropped the tail scenes of a multi-scene script.
 * Supports scene-merged multi-cut clips (`sceneIndex` + optional `sceneEndIndex`)
 * so merging adjacent 3–6s beats into a single 10–15s multi-cut clip is allowed.
 */
export function assertStoryboardCoverage(params: {
  shots: ReadonlyArray<{ sceneIndex?: unknown; sceneEndIndex?: unknown; durationSec?: unknown }>
  expectedUnitIndices: readonly number[]
  requireExplicitCoverage?: boolean
  truncated?: boolean
  contextLabel?: string
  warnings?: string[]
}): void {
  const unitIndices = Array.from(
    new Set(
      params.expectedUnitIndices
        .map((n) => Math.floor(Number(n)))
        .filter((n) => Number.isFinite(n) && n >= 1),
    ),
  ).sort((a, b) => a - b)
  const label = params.contextLabel ? `${params.contextLabel} ` : ''
  const unitCount = unitIndices.length

  if (unitCount === 0) {
    if (params.truncated) {
      throw new Error(`S4 分镜输出触及 token 上限被截断（${label}可能丢失末尾镜头）。`)
    }
    return
  }

  const expectedMin = unitIndices[0]
  const expectedMax = unitIndices[unitCount - 1]
  const coveredSet = new Set<number>()
  let maxCovered = 0

  for (const shot of params.shots) {
    const startIdx = Math.floor(Number(shot?.sceneIndex))
    const endIdxRaw = Math.floor(Number(shot?.sceneEndIndex))
    if (!Number.isFinite(startIdx) || startIdx < expectedMin || startIdx > expectedMax) continue
    const endIdx =
      Number.isFinite(endIdxRaw) && endIdxRaw >= startIdx && endIdxRaw <= expectedMax
        ? endIdxRaw
        : startIdx
    for (let sc = startIdx; sc <= endIdx; sc += 1) {
      coveredSet.add(sc)
    }
    if (endIdx > maxCovered) maxCovered = endIdx
  }

  if (params.requireExplicitCoverage) {
    const missing = unitIndices.filter(index=>!coveredSet.has(index))
    if (missing.length) {
      const startAndTailCovered = coveredSet.has(expectedMin) && maxCovered >= expectedMax - 1
      const smallAdjacentGap = !params.truncated && unitCount >= 4 && missing.length <= 2 && startAndTailCovered
      if (smallAdjacentGap) {
        params.warnings?.push(`S4 分镜${label ? `（${label.trim()}）` : ''}第 ${missing.join('、')} 场未显式标注 sceneEndIndex，已保留现有分镜并提醒人工核对。`)
      } else {
        throw new Error(`S4 分镜未覆盖第 ${missing.join('、')} 场。合并场次请标明 sceneIndex 和 sceneEndIndex。`)
      }
    }
  }
  const distinctCovered = coveredSet.size

  if (params.truncated) {
    if (unitCount === 1 || maxCovered < expectedMax) {
      throw new Error(
        `S4 分镜输出触及 token 上限被截断（${label}仅覆盖到第 ${maxCovered || 0} 场，共需覆盖至第 ${expectedMax} 场）。`,
      )
    }
  }

  if (unitCount >= 6 && maxCovered > 0) {
    // Allow a small tail-merge tolerance (e.g. final 13s clip merging #49-#51 tagged with sceneIndex=49)
    // while strictly rejecting real tail truncation (e.g. stopping at scene 19 of 51).
    const allowedTailGap = Math.max(2, Math.floor(unitCount * 0.1))
    if (maxCovered < expectedMax - allowedTailGap) {
      throw new Error(
        `S4 分镜未覆盖完整故事（${label}最高仅覆盖到第 ${maxCovered} 场，缺失第 ${maxCovered + 1}–${expectedMax} 场，共 ${unitCount} 场）。`,
      )
    }
    const minReasonableShots = Math.max(2, Math.ceil(unitCount * 0.25))
    if (distinctCovered < Math.ceil(unitCount * 0.35) && params.shots.length < minReasonableShots) {
      throw new Error(
        `S4 分镜场次覆盖率过低（${label}仅覆盖 ${distinctCovered}/${unitCount} 场，共 ${params.shots.length} 镜），疑似中途截断或漏场。`,
      )
    }
  } else if (unitCount >= 2 && unitCount < 6 && maxCovered > 0) {
    const singleLongMergedClip =
      params.shots.length === 1
      && unitCount <= 3
      && Number(params.shots[0]?.durationSec) >= 10
    if (maxCovered < expectedMax - 1 && !singleLongMergedClip) {
      throw new Error(
        `S4 分镜分段未覆盖到末尾场次（${label}最高仅覆盖到第 ${maxCovered} 场，目标至第 ${expectedMax} 场）。`,
      )
    }
  }
}

export function evaluateWorkflowQuality(params: {
  stage: WorkflowStage
  artifact: OriginalScriptArtifact | RewrittenScriptArtifact | StoryboardArtifact | Record<string, unknown>
  qcRules?: WorkflowSkillQcRules | null
  retryCount?: number
  checkedAt?: Date
}): WorkflowQcReport {
  const violations: WorkflowQcViolation[] = []
  const rules = params.qcRules || {}
  const stage = params.stage
  const artifact = params.artifact as Record<string, unknown>
  const collectionKey = stage === 'script_analysis'
    ? 'beats'
    : stage === 'script_rewrite'
      ? 'scenes'
      : stage === 'storyboard'
        ? 'shots'
        : 'items'
  const collection = Array.isArray(artifact[collectionKey]) ? artifact[collectionKey] as unknown[] : []
  const text = textOf(
    stage === 'script_analysis'
      ? (artifact.editedScriptText ?? artifact.fullScriptText ?? artifact)
      : stage === 'script_rewrite'
        ? (artifact.fullScriptText ?? artifact)
        : artifact,
  )

  if (isPositiveFinite(rules.maxChars)) {
    const limit = Math.floor(rules.maxChars)
    if (stage === 'asset_extraction' && collection.length > 0) {
      collection.forEach((entry, index) => {
        const rec = asRecord(entry)
        const prompt = typeof rec.imagePrompt === 'string' ? rec.imagePrompt.trim() : ''
        if (prompt.length > rules.maxChars!) {
          const label = (typeof rec.name === 'string' && rec.name.trim())
            || (typeof rec.id === 'string' && rec.id.trim())
            || `#${index + 1}`
          add(
            violations,
            'maxChars',
            `资产「${label}」的生图提示词长度 ${prompt.length} 超过上限 ${limit}。`,
            `items[${index}].imagePrompt`,
          )
        }
      })
    } else if (stage === 'storyboard' && collection.length > 0) {
      collection.forEach((entry, index) => {
        const rec = asRecord(entry)
        const prompt = typeof rec.videoPrompt === 'string' ? rec.videoPrompt.trim() : ''
        if (prompt.length > rules.maxChars!) {
          const label = (typeof rec.shotId === 'string' && rec.shotId.trim())
            || `#${index + 1}`
          add(
            violations,
            'maxChars',
            `镜头 ${label} 的视频提示词长度 ${prompt.length} 超过上限 ${limit}。`,
            `shots[${index}].videoPrompt`,
          )
        }
      })
    } else if (text.length > rules.maxChars) {
      add(violations, 'maxChars', `内容长度 ${text.length} 超过上限 ${limit}。`, collectionKey)
    }
  }
  if (isPositiveFinite(rules.minShots) && collection.length < rules.minShots) {
    add(violations, 'minShots', `数量 ${collection.length} 少于下限 ${Math.floor(rules.minShots)}。`, collectionKey)
  }
  if (isPositiveFinite(rules.maxShots) && collection.length > rules.maxShots) {
    add(violations, 'maxShots', `数量 ${collection.length} 超过上限 ${Math.floor(rules.maxShots)}。`, collectionKey)
  }
  if (isPositiveFinite(rules.maxShotDurationSec) && (stage === 'script_rewrite' || stage === 'storyboard')) {
    const limitSec = rules.maxShotDurationSec
    collection.forEach((entry, index) => {
      const rec = asRecord(entry)
      const durationSec = typeof rec.durationSec === 'number' && Number.isFinite(rec.durationSec) ? rec.durationSec : null
      if (durationSec !== null && durationSec > limitSec) {
        const label = stage === 'storyboard'
          ? ((typeof rec.shotId === 'string' && rec.shotId.trim()) || `#${index + 1}`)
          : `场次 ${rec.sceneIndex ?? index + 1}`
        add(
          violations,
          'maxShotDurationSec',
          `${stage === 'storyboard' ? `镜头 ${label}` : label} 时长 ${durationSec}s 超过上限 ${limitSec}s。`,
          `${collectionKey}[${index}].durationSec`,
        )
      }
    })
  }
  for (const keyword of Array.isArray(rules.requiredKeywords) ? rules.requiredKeywords : []) {
    if (typeof keyword === 'string' && keyword.trim() && !text.toLocaleLowerCase().includes(keyword.trim().toLocaleLowerCase())) {
      add(violations, 'requiredKeywords', `缺少必需关键词「${keyword.trim()}」。`, collectionKey)
    }
  }
  for (const keyword of Array.isArray(rules.forbiddenKeywords) ? rules.forbiddenKeywords : []) {
    if (typeof keyword === 'string' && keyword.trim() && text.toLocaleLowerCase().includes(keyword.trim().toLocaleLowerCase())) {
      add(violations, 'forbiddenKeywords', `包含禁用关键词「${keyword.trim()}」。`, collectionKey)
    }
  }

  return {
    status: violations.length > 0 ? 'failed' : 'passed',
    violations,
    retryCount: Math.max(0, Math.floor(params.retryCount || 0)),
    checkedAt: (params.checkedAt || new Date()).toISOString(),
  }
}

export function normalizeWorkflowQcReport(value: unknown): WorkflowQcReport | null {
  const rec = asRecord(value)
  if (rec.status !== 'passed' && rec.status !== 'warning' && rec.status !== 'failed') return null
  if (!Array.isArray(rec.violations)) return null
  const violations: WorkflowQcViolation[] = []
  for (const entry of rec.violations) {
    const item = asRecord(entry)
    const rule = typeof item.rule === 'string' ? item.rule.trim() : ''
    const message = typeof item.message === 'string' ? item.message.trim() : ''
    const path = typeof item.path === 'string' ? item.path.trim() : ''
    if (!rule || !message) continue
    violations.push({ rule, message, path })
  }
  return {
    status: rec.status,
    violations,
    retryCount: typeof rec.retryCount === 'number' && Number.isFinite(rec.retryCount)
      ? Math.max(0, Math.floor(rec.retryCount))
      : 0,
    checkedAt: typeof rec.checkedAt === 'string' ? rec.checkedAt : '',
  }
}

export function buildQcCorrectionPrompt(report: WorkflowQcReport): string {
  return [
    '上一次输出未通过机器质量检查。请完整重输出符合原 Schema 的 JSON，不要解释，不要省略任何镜头或字段。',
    ...report.violations.map((violation) => `- ${violation.rule} @ ${violation.path}: ${violation.message}`),
  ].join('\n')
}
