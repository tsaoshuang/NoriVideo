export const TEAM_MODEL_PROVIDER_ID = 'team' as const

export type TeamMappedModelType = 'llm' | 'image' | 'video'

export const TEAM_MAPPED_MODEL_TYPES: readonly TeamMappedModelType[] = ['llm', 'image', 'video'] as const

export interface TeamModelMappingEntry {
  /** Opaque alias identifier (never contains upstream provider or real model ID). */
  aliasId: string
  type: TeamMappedModelType
  /** Custom display name shown to sub-accounts. */
  displayName: string
  /** Underlying modelKey that the team admin themselves is allowed to invoke. */
  targetModelKey: string
  enabled: boolean
  sortOrder: number
}

export interface SubaccountModelOverride {
  /** Undefined inherits entry.enabled; boolean explicitly shows or hides for this sub-account. */
  enabled?: boolean
  /** Optional custom display name shown exclusively to this sub-account. */
  displayName?: string
  /** Optional custom target modelKey (must remain within the team admin's allowed models). */
  targetModelKey?: string
}

export interface TeamSubaccountModelMapping {
  /** When true, all sub-accounts under this manager switch to this white-label catalog. */
  enabled: boolean
  entries: TeamModelMappingEntry[]
  /** subaccountUserId -> aliasId -> per-subaccount override */
  subaccountOverrides: Record<string, Record<string, SubaccountModelOverride>>
  updatedAt: string | null
  updatedBy: string | null
}

export interface TeamModelMappingsStore {
  version: 1
  /** managerUserId (workspaceOwnerId) -> TeamSubaccountModelMapping */
  workspaces: Record<string, TeamSubaccountModelMapping>
}

export interface TeamMappingViewer {
  userId?: string | null
  actorId?: string | null
  workspaceOwnerId?: string | null
}

const ALIAS_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,63}$/

function compact(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export function isTeamMappedModelType(value: unknown): value is TeamMappedModelType {
  return value === 'llm' || value === 'image' || value === 'video'
}

export function isValidTeamAliasId(value: unknown): value is string {
  return typeof value === 'string' && ALIAS_ID_PATTERN.test(value.trim())
}

export function composeTeamModelKey(aliasId: string): string {
  return `${TEAM_MODEL_PROVIDER_ID}::${aliasId.trim()}`
}

export function parseTeamModelKey(modelKey: string | null | undefined): { aliasId: string; modelKey: string } | null {
  const normalized = compact(modelKey)
  if (!normalized.startsWith(`${TEAM_MODEL_PROVIDER_ID}::`)) return null
  const aliasId = normalized.slice(TEAM_MODEL_PROVIDER_ID.length + 2).trim()
  if (!isValidTeamAliasId(aliasId)) return null
  return { aliasId, modelKey: composeTeamModelKey(aliasId) }
}

export function isTeamModelKey(modelKey: string | null | undefined): boolean {
  return parseTeamModelKey(modelKey) !== null
}

export function createEmptyTeamSubaccountModelMapping(): TeamSubaccountModelMapping {
  return {
    enabled: false,
    entries: [],
    subaccountOverrides: {},
    updatedAt: null,
    updatedBy: null,
  }
}

export function isSubaccountViewer(viewer?: TeamMappingViewer | null): boolean {
  if (!viewer) return false
  const actorId = compact(viewer.actorId || viewer.userId)
  const workspaceOwnerId = compact(viewer.workspaceOwnerId)
  return Boolean(actorId && workspaceOwnerId && actorId !== workspaceOwnerId)
}

export function getActiveTeamMappingForSubaccount(
  teamModelMappings: Record<string, TeamSubaccountModelMapping> | undefined,
  viewer?: TeamMappingViewer | null,
): {
  managerId: string
  subaccountId: string
  mapping: TeamSubaccountModelMapping
} | null {
  if (!teamModelMappings || !isSubaccountViewer(viewer)) return null
  const subaccountId = compact(viewer?.actorId || viewer?.userId)
  const managerId = compact(viewer?.workspaceOwnerId)
  const mapping = teamModelMappings[managerId]
  if (!mapping || mapping.enabled !== true) return null
  return { managerId, subaccountId, mapping }
}

export interface EffectiveTeamMappingEntry {
  aliasId: string
  modelKey: string
  type: TeamMappedModelType
  displayName: string
  targetModelKey: string
  enabled: boolean
  sortOrder: number
}

/**
 * Computes effective mapping rows for a specific sub-account by layering
 * per-subaccount overrides (enabled, displayName, targetModelKey) over the
 * team-wide entries.
 */
export function resolveEffectiveTeamEntriesForSubaccount(
  mapping: TeamSubaccountModelMapping,
  subaccountId: string,
  type?: TeamMappedModelType,
): EffectiveTeamMappingEntry[] {
  const overrides = mapping.subaccountOverrides?.[subaccountId] || {}
  const entries = Array.isArray(mapping.entries) ? mapping.entries : []
  return entries
    .filter((entry) => !type || entry.type === type)
    .slice()
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.aliasId.localeCompare(b.aliasId))
    .map((entry) => {
      const override = overrides[entry.aliasId]
      const enabled = typeof override?.enabled === 'boolean' ? override.enabled : entry.enabled === true
      const displayName = compact(override?.displayName) || compact(entry.displayName) || entry.aliasId
      const targetModelKey = compact(override?.targetModelKey) || compact(entry.targetModelKey)
      return {
        aliasId: entry.aliasId,
        modelKey: composeTeamModelKey(entry.aliasId),
        type: entry.type,
        displayName,
        targetModelKey,
        enabled,
        sortOrder: entry.sortOrder ?? 0,
      }
    })
}
