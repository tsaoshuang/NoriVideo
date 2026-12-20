#!/usr/bin/env node
/**
 * Compiles standard Agent Skill directories under `standards/workflow-skills/<slug>/`
 * into the client-safe TypeScript bundle `src/lib/batch-workflow/builtin-skill-packages.generated.ts`.
 *
 * Keeps `standards/workflow-skills/` as the single canonical source of truth while
 * preventing Next.js client bundles from importing `node:fs`.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const REPO_ROOT = path.resolve(__dirname, '../..')
const SKILLS_ROOT = path.join(REPO_ROOT, 'standards', 'workflow-skills')
const OUTPUT_FILE = path.join(REPO_ROOT, 'src', 'lib', 'batch-workflow', 'builtin-skill-packages.generated.ts')

const IGNORED = new Set(['.DS_Store', '.git', '__pycache__', 'node_modules', '.pytest_cache'])

function walkFiles(baseDir, currentDir, out) {
  const entries = fs.readdirSync(currentDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    if (IGNORED.has(entry.name) || entry.name.startsWith('._')) continue
    const full = path.join(currentDir, entry.name)
    if (entry.isDirectory()) {
      walkFiles(baseDir, full, out)
    } else if (entry.isFile()) {
      const rel = path.relative(baseDir, full).replace(/\\/g, '/')
      out[rel] = fs.readFileSync(full, 'utf8').replace(/\r\n?/g, '\n')
    }
  }
}

export function generateBuiltinSkillPackagesSource() {
  const dirs = fs.readdirSync(SKILLS_ROOT, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !IGNORED.has(d.name))
    .sort((a, b) => a.name.localeCompare(b.name))

  const map = {}
  for (const dir of dirs) {
    const files = {}
    walkFiles(path.join(SKILLS_ROOT, dir.name), path.join(SKILLS_ROOT, dir.name), files)
    if (!files['SKILL.md']) {
      throw new Error(`Missing required SKILL.md in standards/workflow-skills/${dir.name}`)
    }
    map[dir.name] = files
  }

  return [
    '/**',
    ' * AUTO-GENERATED from `standards/workflow-skills/<slug>/` via:',
    ' *   node scripts/batch-workflow/sync-builtin-skill-packages.mjs',
    ' * Do NOT edit manually; update files under `standards/workflow-skills/` and re-sync.',
    ' */',
    '',
    `export const BUILTIN_SKILL_PACKAGE_FILES: Record<string, Record<string, string>> = ${JSON.stringify(map, null, 2)}`,
    '',
  ].join('\n')
}

const source = generateBuiltinSkillPackagesSource()
if (process.argv.includes('--check')) {
  const current = fs.existsSync(OUTPUT_FILE) ? fs.readFileSync(OUTPUT_FILE, 'utf8') : ''
  if (current !== source) {
    console.error('builtin-skill-packages.generated.ts is out of sync with standards/workflow-skills/')
    process.exit(1)
  }
  console.log('builtin-skill-packages.generated.ts is in sync.')
} else {
  fs.writeFileSync(OUTPUT_FILE, source, 'utf8')
  console.log(`Synced ${OUTPUT_FILE}`)
}
