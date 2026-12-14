#!/usr/bin/env node
/**
 * Idempotent importer for the Jike AI 4-stage Skill Suite + WorkflowTemplate.
 *
 * Reads `docs/jikeai-skill-handoff/jikeai-platform-skill-suite.json` (or `--json` / `SUITE_JSON_PATH`),
 * resolves or creates the 4 `workflow_skills` rows (reusing existing `id` when core content is
 * identical so re-runs never inflate `version`), binds the real DB UUIDs onto
 * `workflow_templates.stages[0..3]` (with `video_gen` bound to `{ skillId: null, skillSlug: "" }`),
 * keeps `isDefault: false` on every record, and runs post-write verification queries.
 *
 * Usage:
 *   node scripts/batch-workflow/import-jikeai-skill-suite.mjs
 *   node scripts/batch-workflow/import-jikeai-skill-suite.mjs --json path/to/suite.json --user-id <id>
 *   node scripts/batch-workflow/import-jikeai-skill-suite.mjs --update --force-version
 *   node scripts/batch-workflow/import-jikeai-skill-suite.mjs --dry-run
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { PrismaClient } from '@prisma/client'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

export const DEFAULT_SUITE_RELATIVE_PATH = 'docs/jikeai-skill-handoff/jikeai-platform-skill-suite.json'
export const REQUIRED_SKILL_STAGES = [
  'script_analysis',
  'script_rewrite',
  'asset_extraction',
  'storyboard',
]
export const WORKFLOW_STAGES_ORDER = [
  ...REQUIRED_SKILL_STAGES,
  'video_gen',
]
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function cleanText(value, maxLen) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return typeof maxLen === 'number' ? trimmed.slice(0, maxLen) : trimmed
}

export function normalizeFewShotExamples(value) {
  if (!Array.isArray(value)) return []
  return value
    .map((entry) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null
      const title = cleanText(entry.title, 120)
      const input = typeof entry.input === 'string' ? entry.input.trim() : ''
      const output = typeof entry.output === 'string' ? entry.output.trim() : ''
      if (!title && !input && !output) return null
      return { title: title || '示例', input, output }
    })
    .filter(Boolean)
    .slice(0, 10)
}

export function stableJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableJson(entry ?? null)).join(',')}]`
  }
  if (value && typeof value === 'object') {
    return `{${Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry ?? null)}`)
      .join(',')}}`
  }
  return JSON.stringify(value === undefined ? null : value)
}

export function normalizeSkillCoreFields(skill) {
  return {
    name: cleanText(skill.name, 191),
    track: cleanText(skill.track, 64),
    description: cleanText(skill.description, 1000) || null,
    systemPrompt: typeof skill.systemPrompt === 'string' ? skill.systemPrompt.trim() : '',
    fewShotExamples: normalizeFewShotExamples(skill.fewShotExamples),
    outputSchema: skill.outputSchema && typeof skill.outputSchema === 'object' && !Array.isArray(skill.outputSchema)
      ? skill.outputSchema
      : null,
    modelPreferences: skill.modelPreferences && typeof skill.modelPreferences === 'object' && !Array.isArray(skill.modelPreferences)
      ? skill.modelPreferences
      : null,
    qcRules: skill.qcRules && typeof skill.qcRules === 'object' && !Array.isArray(skill.qcRules)
      ? skill.qcRules
      : null,
  }
}

export function hasIdenticalSkillCoreFields(existingRow, incomingSkill) {
  const existing = normalizeSkillCoreFields(existingRow)
  const incoming = normalizeSkillCoreFields(incomingSkill)
  return (
    existing.name === incoming.name
    && existing.track === incoming.track
    && (existing.description || '') === (incoming.description || '')
    && existing.systemPrompt === incoming.systemPrompt
    && stableJson(existing.fewShotExamples) === stableJson(incoming.fewShotExamples)
    && stableJson(existing.outputSchema) === stableJson(incoming.outputSchema)
    && stableJson(existing.modelPreferences) === stableJson(incoming.modelPreferences)
    && stableJson(existing.qcRules) === stableJson(incoming.qcRules)
  )
}

export function normalizeUserIdArg(raw) {
  if (raw === undefined || raw === null) return null
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.toLowerCase() === 'null') return null
  return trimmed
}

export function parseCliArgs(argv = process.argv.slice(2), env = process.env) {
  let jsonPath = env.SUITE_JSON_PATH ? env.SUITE_JSON_PATH.trim() : ''
  let userId = normalizeUserIdArg(env.TARGET_USER_ID)
  let update = false
  let forceVersion = false
  let dryRun = false

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--json' && argv[i + 1] !== undefined) {
      jsonPath = argv[i + 1]
      i += 1
    } else if (arg.startsWith('--json=')) {
      jsonPath = arg.slice('--json='.length)
    } else if (arg === '--user-id' && argv[i + 1] !== undefined) {
      userId = normalizeUserIdArg(argv[i + 1])
      i += 1
    } else if (arg.startsWith('--user-id=')) {
      userId = normalizeUserIdArg(arg.slice('--user-id='.length))
    } else if (arg === '--update') {
      update = true
    } else if (arg === '--force-version') {
      forceVersion = true
    } else if (arg === '--dry-run') {
      dryRun = true
    } else if (arg === '--help' || arg === '-h') {
      return { help: true, jsonPath, userId, update, forceVersion, dryRun }
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`)
    }
  }

  return { help: false, jsonPath, userId, update, forceVersion, dryRun }
}

export function resolveSuiteJsonPath(explicitPath) {
  if (explicitPath) {
    return path.resolve(process.cwd(), explicitPath)
  }
  const cwdCandidate = path.resolve(process.cwd(), DEFAULT_SUITE_RELATIVE_PATH)
  if (fs.existsSync(cwdCandidate)) {
    return cwdCandidate
  }
  return path.resolve(__dirname, '..', '..', DEFAULT_SUITE_RELATIVE_PATH)
}

export function validateSuitePayload(suite) {
  if (!suite || typeof suite !== 'object' || Array.isArray(suite)) {
    throw new Error('Suite JSON must be a top-level object.')
  }
  if (!Array.isArray(suite.skills) || suite.skills.length !== REQUIRED_SKILL_STAGES.length) {
    throw new Error(`Suite JSON must define ${REQUIRED_SKILL_STAGES.length} skills (${REQUIRED_SKILL_STAGES.join(', ')}).`)
  }
  const seenStages = new Set()
  const seenSlugs = new Set()
  for (const skill of suite.skills) {
    if (!skill || typeof skill !== 'object') {
      throw new Error('Each suite skill must be an object.')
    }
    if (!REQUIRED_SKILL_STAGES.includes(skill.stage)) {
      throw new Error(`Invalid skill stage: ${String(skill.stage)}`)
    }
    if (seenStages.has(skill.stage)) {
      throw new Error(`Duplicate skill stage in suite: ${skill.stage}`)
    }
    seenStages.add(skill.stage)

    const slug = cleanText(skill.slug, 128)
    if (!slug || seenSlugs.has(slug)) {
      throw new Error(`Invalid or duplicate skill slug: ${String(skill.slug)}`)
    }
    seenSlugs.add(slug)

    if (!cleanText(skill.name, 191)) {
      throw new Error(`Missing skill name for ${slug}`)
    }
    if (typeof skill.systemPrompt !== 'string' || !skill.systemPrompt.trim()) {
      throw new Error(`Missing systemPrompt for ${slug}`)
    }
    if (skill.stage === 'storyboard' && skill.systemPrompt.includes('[出镜角色-物品-场景]')) {
      throw new Error(`Storyboard skill ${slug} must not contain legacy literal [出镜角色-物品-场景]`)
    }
  }
  for (const stage of REQUIRED_SKILL_STAGES) {
    if (!seenStages.has(stage)) {
      throw new Error(`Suite JSON missing required stage: ${stage}`)
    }
  }

  const tpl = suite.workflowTemplate
  if (!tpl || typeof tpl !== 'object' || Array.isArray(tpl)) {
    throw new Error('Suite JSON missing workflowTemplate object.')
  }
  if (!cleanText(tpl.slug, 128) || !cleanText(tpl.name, 191) || !cleanText(tpl.track, 64)) {
    throw new Error('workflowTemplate requires non-empty slug, name, and track.')
  }
  if (!Array.isArray(tpl.stages) || tpl.stages.length !== WORKFLOW_STAGES_ORDER.length) {
    throw new Error(`workflowTemplate.stages must contain all ${WORKFLOW_STAGES_ORDER.length} stages.`)
  }
  for (let idx = 0; idx < WORKFLOW_STAGES_ORDER.length; idx += 1) {
    const expectedStage = WORKFLOW_STAGES_ORDER[idx]
    const stageEntry = tpl.stages[idx]
    if (!stageEntry || stageEntry.stage !== expectedStage) {
      throw new Error(`workflowTemplate.stages[${idx}] must be ${expectedStage} (got ${String(stageEntry?.stage)}).`)
    }
    if (expectedStage !== 'video_gen' && !seenSlugs.has(cleanText(stageEntry.skillSlug, 128))) {
      throw new Error(`workflowTemplate.stages[${idx}].skillSlug "${String(stageEntry.skillSlug)}" does not match any suite skill.`)
    }
  }
}

export function buildBoundTemplateStages(templateStages, skillIdBySlug) {
  return templateStages.map((stageEntry) => {
    if (stageEntry.stage === 'video_gen') {
      return {
        ...stageEntry,
        skillId: null,
        skillSlug: '',
      }
    }
    const slug = cleanText(stageEntry.skillSlug, 128)
    const resolvedSkillId = skillIdBySlug[slug]
    if (!resolvedSkillId || typeof resolvedSkillId !== 'string') {
      throw new Error(`Missing resolved DB skillId for slug: ${slug}`)
    }
    if (resolvedSkillId.startsWith('builtin-skill:')) {
      throw new Error(`Refusing to bind non-DB builtin-skill ID onto template stage ${stageEntry.stage}: ${resolvedSkillId}`)
    }
    return {
      ...stageEntry,
      skillSlug: slug,
      skillId: resolvedSkillId,
    }
  })
}

function parseStagesValue(rawStages) {
  if (Array.isArray(rawStages)) return rawStages
  if (typeof rawStages === 'string') {
    const parsed = JSON.parse(rawStages)
    if (Array.isArray(parsed)) return parsed
  }
  return []
}

function isSameTemplatePayload(existingTpl, incomingTpl, boundStages) {
  if (!existingTpl) return false
  const existingStages = parseStagesValue(existingTpl.stages)
  return (
    cleanText(existingTpl.name, 191) === cleanText(incomingTpl.name, 191)
    && cleanText(existingTpl.track, 64) === cleanText(incomingTpl.track, 64)
    && (cleanText(existingTpl.description, 1000) || null) === (cleanText(incomingTpl.description, 1000) || null)
    && existingTpl.isDefault === false
    && stableJson(existingStages) === stableJson(boundStages)
  )
}

function assertRealUuid(id, label) {
  if (typeof id !== 'string' || !id.trim()) {
    throw new Error(`${label} is missing an ID.`)
  }
  if (id.startsWith('builtin-skill:')) {
    throw new Error(`${label} must not be a builtin-skill:* ID (${id}).`)
  }
  if (!UUID_RE.test(id.trim())) {
    throw new Error(`${label} must be a valid UUID (got ${id}).`)
  }
}

/**
 * Post-write verification against DB confirming `workflow_templates.stages[0..3]`
 * all reference real non-`builtin-skill:` UUIDs matching the 4 `workflow_skills` rows.
 */
export async function verifyImportedSuite(prisma, {
  userId = null,
  templateSlug,
  expectedSkills,
}) {
  const tplRow = await prisma.workflowTemplate.findFirst({
    where: { userId, slug: templateSlug },
    orderBy: [{ updatedAt: 'desc' }],
  })
  if (!tplRow) {
    throw new Error(`Verification failed: workflow_templates row not found for slug=${templateSlug}, userId=${String(userId)}`)
  }
  if (tplRow.isDefault !== false) {
    throw new Error(`Verification failed: workflowTemplate ${templateSlug} must have isDefault=false (got ${String(tplRow.isDefault)})`)
  }

  const stages = parseStagesValue(tplRow.stages)
  if (stages.length !== WORKFLOW_STAGES_ORDER.length) {
    throw new Error(`Verification failed: expected ${WORKFLOW_STAGES_ORDER.length} stages on template ${templateSlug}, got ${stages.length}`)
  }

  const stage4 = stages[4]
  if (!stage4 || stage4.stage !== 'video_gen' || stage4.skillId !== null || stage4.skillSlug !== '') {
    throw new Error(`Verification failed: stage[4] (video_gen) must have { skillId: null, skillSlug: "" }, got ${JSON.stringify(stage4)}`)
  }

  const boundStages = stages.slice(0, 4)
  const expectedBySlug = new Map(expectedSkills.map((s) => [s.slug, s]))
  const boundIds = []
  for (let i = 0; i < boundStages.length; i += 1) {
    const st = boundStages[i]
    const expectedStage = REQUIRED_SKILL_STAGES[i]
    if (!st || st.stage !== expectedStage) {
      throw new Error(`Verification failed: stages[${i}].stage expected ${expectedStage}, got ${String(st?.stage)}`)
    }
    assertRealUuid(st.skillId, `template.stages[${i}].skillId (${st.stage})`)
    if (!expectedBySlug.has(st.skillSlug)) {
      throw new Error(`Verification failed: stages[${i}].skillSlug "${String(st.skillSlug)}" is not part of the suite`)
    }
    boundIds.push(st.skillId)
  }

  const skillRows = await prisma.workflowSkill.findMany({
    where: { id: { in: boundIds } },
  })
  const skillById = new Map(skillRows.map((row) => [row.id, row]))

  const verifiedBindings = boundStages.map((st) => {
    const row = skillById.get(st.skillId)
    if (!row) {
      throw new Error(`Verification failed: workflow_skills row missing for bound ID ${st.skillId} (${st.skillSlug})`)
    }
    if (row.slug !== st.skillSlug || row.stage !== st.stage) {
      throw new Error(`Verification failed: bound skill ${row.id} mismatch (expected ${st.stage}/${st.skillSlug}, got ${row.stage}/${row.slug})`)
    }
    if (row.userId !== userId) {
      throw new Error(`Verification failed: skill ${row.id} userId expected ${String(userId)}, got ${String(row.userId)}`)
    }
    if (row.isDefault !== false) {
      throw new Error(`Verification failed: skill ${row.id} (${row.slug}) must have isDefault=false`)
    }
    return {
      stage: st.stage,
      skillId: row.id,
      skillSlug: row.slug,
      version: row.version,
      isDefault: row.isDefault,
    }
  })

  return {
    templateId: tplRow.id,
    templateSlug: tplRow.slug,
    templateUserId: tplRow.userId,
    templateIsDefault: tplRow.isDefault,
    bindings: verifiedBindings,
    videoGenStage: {
      stage: stage4.stage,
      skillId: stage4.skillId,
      skillSlug: stage4.skillSlug,
    },
  }
}

export async function importJikeaiSkillSuite(prisma, {
  suite,
  userId = null,
  update = false,
  forceVersion = false,
  dryRun = false,
}) {
  validateSuitePayload(suite)

  const targetUserId = normalizeUserIdArg(userId)
  const skillIdBySlug = {}
  const skillResults = []

  for (const skill of suite.skills) {
    const slug = cleanText(skill.slug, 128)
    const core = normalizeSkillCoreFields(skill)
    const existing = await prisma.workflowSkill.findFirst({
      where: { userId: targetUserId, slug, stage: skill.stage },
      orderBy: [{ version: 'desc' }, { updatedAt: 'desc' }],
    })

    if (existing) {
      const identical = hasIdenticalSkillCoreFields(existing, skill)
      if (identical && !forceVersion) {
        if (!dryRun && existing.isDefault !== false && typeof prisma.workflowSkill.update === 'function') {
          await prisma.workflowSkill.update({
            where: { id: existing.id },
            data: { isDefault: false },
          })
        }
        skillIdBySlug[slug] = existing.id
        skillResults.push({
          action: 'reused',
          stage: skill.stage,
          slug,
          id: existing.id,
          version: existing.version,
          isDefault: false,
        })
        continue
      }

      const nextVersion = existing.version + 1
      const changeNote = cleanText(skill.changeNote, 2000)
        || (forceVersion ? `强制同步版本 v${nextVersion}` : `同步更新版本 v${nextVersion}`)

      if (dryRun) {
        const previewId = existing.id
        skillIdBySlug[slug] = previewId
        skillResults.push({
          action: 'would_create_version',
          stage: skill.stage,
          slug,
          id: previewId,
          version: nextVersion,
          parentSkillId: existing.id,
          isDefault: false,
        })
        continue
      }

      const created = await prisma.workflowSkill.create({
        data: {
          userId: targetUserId,
          slug,
          name: core.name,
          track: core.track,
          stage: skill.stage,
          version: nextVersion,
          parentSkillId: existing.id,
          changeNote,
          isDefault: false,
          description: core.description,
          systemPrompt: core.systemPrompt,
          fewShotExamples: core.fewShotExamples,
          ...(core.outputSchema ? { outputSchema: core.outputSchema } : {}),
          ...(core.modelPreferences ? { modelPreferences: core.modelPreferences } : {}),
          ...(core.qcRules ? { qcRules: core.qcRules } : {}),
        },
      })
      skillIdBySlug[slug] = created.id
      skillResults.push({
        action: 'created_version',
        stage: skill.stage,
        slug,
        id: created.id,
        version: created.version,
        parentSkillId: existing.id,
        isDefault: false,
      })
      continue
    }

    const initialVersion = typeof skill.version === 'number' && Number.isFinite(skill.version) && skill.version >= 1
      ? Math.floor(skill.version)
      : 1

    if (dryRun) {
      skillIdBySlug[slug] = '00000000-0000-4000-8000-000000000000'
      skillResults.push({
        action: 'would_create',
        stage: skill.stage,
        slug,
        id: null,
        version: initialVersion,
        isDefault: false,
      })
      continue
    }

    const created = await prisma.workflowSkill.create({
      data: {
        userId: targetUserId,
        slug,
        name: core.name,
        track: core.track,
        stage: skill.stage,
        version: initialVersion,
        parentSkillId: null,
        changeNote: cleanText(skill.changeNote, 2000) || '初始导入即刻导演套组',
        isDefault: false,
        description: core.description,
        systemPrompt: core.systemPrompt,
        fewShotExamples: core.fewShotExamples,
        ...(core.outputSchema ? { outputSchema: core.outputSchema } : {}),
        ...(core.modelPreferences ? { modelPreferences: core.modelPreferences } : {}),
        ...(core.qcRules ? { qcRules: core.qcRules } : {}),
      },
    })
    skillIdBySlug[slug] = created.id
    skillResults.push({
      action: 'created',
      stage: skill.stage,
      slug,
      id: created.id,
      version: created.version,
      isDefault: false,
    })
  }

  const tpl = suite.workflowTemplate
  const tplSlug = cleanText(tpl.slug, 128)
  const boundStages = buildBoundTemplateStages(tpl.stages, skillIdBySlug)
  const existingTpl = await prisma.workflowTemplate.findFirst({
    where: { userId: targetUserId, slug: tplSlug },
    orderBy: [{ updatedAt: 'desc' }],
  })

  let templateResult
  if (dryRun) {
    templateResult = {
      action: existingTpl ? 'would_update' : 'would_create',
      id: existingTpl?.id || null,
      slug: tplSlug,
      isDefault: false,
      stages: boundStages,
    }
    return {
      dryRun: true,
      userId: targetUserId,
      skills: skillResults,
      template: templateResult,
      verification: null,
    }
  }

  let savedTpl
  let templateAction
  if (existingTpl) {
    if (!update && isSameTemplatePayload(existingTpl, tpl, boundStages)) {
      savedTpl = existingTpl
      templateAction = 'reused'
    } else {
      savedTpl = await prisma.workflowTemplate.update({
        where: { id: existingTpl.id },
        data: {
          name: cleanText(tpl.name, 191),
          track: cleanText(tpl.track, 64),
          description: cleanText(tpl.description, 1000) || null,
          stages: boundStages,
          isDefault: false,
        },
      })
      templateAction = 'updated'
    }
  } else {
    savedTpl = await prisma.workflowTemplate.create({
      data: {
        userId: targetUserId,
        slug: tplSlug,
        name: cleanText(tpl.name, 191),
        track: cleanText(tpl.track, 64),
        description: cleanText(tpl.description, 1000) || null,
        stages: boundStages,
        isDefault: false,
      },
    })
    templateAction = 'created'
  }

  templateResult = {
    action: templateAction,
    id: savedTpl.id,
    slug: savedTpl.slug,
    isDefault: savedTpl.isDefault,
  }

  const verification = await verifyImportedSuite(prisma, {
    userId: targetUserId,
    templateSlug: tplSlug,
    expectedSkills: suite.skills,
  })

  return {
    dryRun: false,
    userId: targetUserId,
    skills: skillResults,
    template: templateResult,
    verification,
  }
}

async function runCli() {
  const args = parseCliArgs()
  if (args.help) {
    console.log([
      'Usage: node scripts/batch-workflow/import-jikeai-skill-suite.mjs [options]',
      '',
      'Options:',
      `  --json <path>      Suite JSON path (default: ${DEFAULT_SUITE_RELATIVE_PATH} or $SUITE_JSON_PATH)`,
      '  --user-id <id>     Target workspace userId (default: null = platform-wide)',
      '  --update           Force template row update even if payload appears unchanged',
      '  --force-version    Create version + 1 for skills even when content matches',
      '  --dry-run          Inspect existing DB state and print plan without writing',
    ].join('\n'))
    return
  }

  const resolvedPath = resolveSuiteJsonPath(args.jsonPath)
  const suite = JSON.parse(fs.readFileSync(resolvedPath, 'utf8'))
  const prisma = new PrismaClient()
  try {
    const result = await importJikeaiSkillSuite(prisma, {
      suite,
      userId: args.userId,
      update: args.update,
      forceVersion: args.forceVersion,
      dryRun: args.dryRun,
    })
    console.log(JSON.stringify({ jsonPath: resolvedPath, ...result }, null, 2))
  } finally {
    await prisma.$disconnect()
  }
}

const isEntrypoint = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
if (isEntrypoint) {
  runCli().catch((err) => {
    console.error('[import-jikeai-skill-suite] FAILED:', err)
    process.exit(1)
  })
}
