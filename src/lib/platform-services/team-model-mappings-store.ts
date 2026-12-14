import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { resolveServiceConfigPath } from '@/lib/service-config'
import {
  createEmptyTeamSubaccountModelMapping,
  isTeamMappedModelType,
  isValidTeamAliasId,
  type SubaccountModelOverride,
  type TeamModelMappingEntry,
  type TeamModelMappingsStore,
  type TeamSubaccountModelMapping,
} from './team-model-mappings-contract'

const EMPTY_STORE: TeamModelMappingsStore = { version: 1, workspaces: {} }

let cachedStore: TeamModelMappingsStore | null = null
let cachedPath: string | null = null
let cachedSignature: string | null = null

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function compact(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export function resolveTeamModelMappingsPath(): string {
  const override = compact(process.env.NORI_TEAM_MODEL_MAPPINGS_PATH)
  if (override) {
    return path.isAbsolute(override) ? override : path.join(process.cwd(), override)
  }
  const servicePath = resolveServiceConfigPath()
  if (servicePath) {
    return path.join(path.dirname(servicePath), 'team-model-mappings.json')
  }
  return path.join(process.cwd(), 'data', 'team-model-mappings.json')
}

function fileSignature(filePath: string): string | null {
  try {
    const stat = fs.statSync(filePath)
    return `${stat.mtimeMs}:${stat.size}:${stat.ino}`
  } catch {
    return null
  }
}

export function generateOpaqueTeamAliasId(): string {
  return `m_${randomBytes(5).toString('hex')}`
}

export function normalizeTeamSubaccountModelMapping(raw: unknown): TeamSubaccountModelMapping {
  if (!isRecord(raw)) return createEmptyTeamSubaccountModelMapping()
  const enabled = raw.enabled === true
  const seenAliases = new Set<string>()
  const entries: TeamModelMappingEntry[] = []
  const rawEntries = Array.isArray(raw.entries) ? raw.entries : []
  for (let index = 0; index < rawEntries.length; index += 1) {
    const item = rawEntries[index]
    if (!isRecord(item)) continue
    const aliasId = compact(item.aliasId)
    const type = item.type
    const displayName = compact(item.displayName).slice(0, 64)
    const targetModelKey = compact(item.targetModelKey)
    if (!isValidTeamAliasId(aliasId) || seenAliases.has(aliasId) || !isTeamMappedModelType(type) || !displayName || !targetModelKey) {
      continue
    }
    seenAliases.add(aliasId)
    entries.push({
      aliasId,
      type,
      displayName,
      targetModelKey,
      enabled: item.enabled !== false,
      sortOrder: typeof item.sortOrder === 'number' && Number.isFinite(item.sortOrder) ? Math.floor(item.sortOrder) : index,
    })
  }

  const subaccountOverrides: Record<string, Record<string, SubaccountModelOverride>> = {}
  if (isRecord(raw.subaccountOverrides)) {
    for (const [rawSubId, rawPerAlias] of Object.entries(raw.subaccountOverrides)) {
      const subId = compact(rawSubId)
      if (!subId || subId.length > 191 || !isRecord(rawPerAlias)) continue
      const perAlias: Record<string, SubaccountModelOverride> = {}
      for (const [rawAliasId, rawOverride] of Object.entries(rawPerAlias)) {
        const aliasId = compact(rawAliasId)
        if (!seenAliases.has(aliasId) || !isRecord(rawOverride)) continue
        const nextOverride: SubaccountModelOverride = {}
        if (typeof rawOverride.enabled === 'boolean') nextOverride.enabled = rawOverride.enabled
        const customName = compact(rawOverride.displayName).slice(0, 64)
        if (customName) nextOverride.displayName = customName
        const customTarget = compact(rawOverride.targetModelKey)
        if (customTarget) nextOverride.targetModelKey = customTarget
        if (Object.keys(nextOverride).length > 0) {
          perAlias[aliasId] = nextOverride
        }
      }
      if (Object.keys(perAlias).length > 0) {
        subaccountOverrides[subId] = perAlias
      }
    }
  }

  return {
    enabled,
    entries,
    subaccountOverrides,
    updatedAt: compact(raw.updatedAt) || null,
    updatedBy: compact(raw.updatedBy) || null,
  }
}

export function readTeamModelMappingsStore(): TeamModelMappingsStore {
  const filePath = resolveTeamModelMappingsPath()
  const signature = fileSignature(filePath)
  if (!signature) {
    cachedStore = null
    cachedPath = filePath
    cachedSignature = null
    return EMPTY_STORE
  }
  if (cachedStore && cachedPath === filePath && cachedSignature === signature) {
    return cachedStore
  }
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown
    if (!isRecord(raw) || !isRecord(raw.workspaces)) {
      cachedStore = EMPTY_STORE
      cachedPath = filePath
      cachedSignature = signature
      return EMPTY_STORE
    }
    const workspaces: Record<string, TeamSubaccountModelMapping> = {}
    for (const [rawManagerId, rawMapping] of Object.entries(raw.workspaces)) {
      const managerId = compact(rawManagerId)
      if (!managerId || managerId.length > 191) continue
      workspaces[managerId] = normalizeTeamSubaccountModelMapping(rawMapping)
    }
    cachedStore = { version: 1, workspaces }
    cachedPath = filePath
    cachedSignature = signature
    return cachedStore
  } catch {
    return EMPTY_STORE
  }
}

export function getTeamSubaccountModelMapping(managerUserId: string): TeamSubaccountModelMapping {
  const id = compact(managerUserId)
  if (!id) return createEmptyTeamSubaccountModelMapping()
  const store = readTeamModelMappingsStore()
  return store.workspaces[id]
    ? JSON.parse(JSON.stringify(store.workspaces[id])) as TeamSubaccountModelMapping
    : createEmptyTeamSubaccountModelMapping()
}

export function saveTeamSubaccountModelMapping(
  managerUserId: string,
  mapping: TeamSubaccountModelMapping,
): TeamSubaccountModelMapping {
  const id = compact(managerUserId)
  if (!id) throw new Error('TEAM_MAPPING_MANAGER_REQUIRED')
  const filePath = resolveTeamModelMappingsPath()
  const current = readTeamModelMappingsStore()
  const normalized = normalizeTeamSubaccountModelMapping({
    ...mapping,
    updatedAt: new Date().toISOString(),
    updatedBy: id,
  })
  const nextStore: TeamModelMappingsStore = {
    version: 1,
    workspaces: {
      ...current.workspaces,
      [id]: normalized,
    },
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}`
  fs.writeFileSync(tempPath, `${JSON.stringify(nextStore, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  fs.renameSync(tempPath, filePath)
  cachedStore = nextStore
  cachedPath = filePath
  cachedSignature = fileSignature(filePath)
  return normalized
}

export function resetTeamModelMappingsCache(): void {
  cachedStore = null
  cachedPath = null
  cachedSignature = null
}
