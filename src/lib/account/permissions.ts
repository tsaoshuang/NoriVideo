export const ACCOUNT_ROLES = ['super_admin', 'admin', 'personal', 'writer', 'asset', 'storyboard', 'reviewer'] as const
export const MANAGEMENT_ROLES = ['super_admin', 'admin'] as const
export const WORKSPACE_OWNER_ROLES = ['super_admin', 'admin', 'personal'] as const
export const SUBACCOUNT_ROLES = ['writer', 'asset', 'storyboard', 'reviewer'] as const
export const ACCOUNT_STATUSES = ['active', 'disabled'] as const
export const ACCOUNT_PERMISSION_KEYS = [
  'read',
  'workCreate',
  'projectCreate',
  'scriptWrite',
  'assetWrite',
  'storyboardWrite',
  'toolboxUse',
  'canvasWrite',
  'admin',
  'experience_distribution',
  'team_manage',
  'distribution_ops',
] as const

export type AccountRole = typeof ACCOUNT_ROLES[number]
export type ManagementRole = typeof MANAGEMENT_ROLES[number]
export type WorkspaceOwnerRole = typeof WORKSPACE_OWNER_ROLES[number]
export type SubaccountRole = typeof SUBACCOUNT_ROLES[number]
export type AccountStatus = typeof ACCOUNT_STATUSES[number]
export type AccountPermission = typeof ACCOUNT_PERMISSION_KEYS[number]

export const ACCOUNT_ROLE_DEFINITIONS: ReadonlyArray<{
  role: AccountRole
  label: string
  shortLabel: string
  description: string
}> = [
  { role: 'super_admin', label: '平台 Admin', shortLabel: '平台 Admin', description: '通过独立控制台创建和维护直属管理账号' },
  { role: 'admin', label: '管理账号', shortLabel: '管理', description: '拥有团队工作区全部读写、设置及账号管理权限' },
  { role: 'personal', label: '个人创作者', shortLabel: '个人', description: '个人体验空间创作者，拥有创作与个人推广能力，无管理后台权限' },
  { role: 'writer', label: '子账号', shortLabel: '成员', description: '统一创作能力；项目范围由项目成员关系决定' },
  { role: 'asset', label: '子账号', shortLabel: '成员', description: '历史角色标识，仅用于兼容显示' },
  { role: 'storyboard', label: '子账号', shortLabel: '成员', description: '历史角色标识，仅用于兼容显示' },
  { role: 'reviewer', label: '子账号', shortLabel: '成员', description: '历史角色标识，仅用于兼容显示' },
]

export const ACCOUNT_PERMISSION_DEFINITIONS: ReadonlyArray<{
  key: AccountPermission
  label: string
  description: string
}> = [
  { key: 'read', label: '读取团队内容', description: '查看所属管理账号分配的项目、作品和资产' },
  { key: 'workCreate', label: '允许立项', description: '创建新项目并自动成为该项目组长；默认关闭' },
  { key: 'projectCreate', label: '创建作品', description: '在参与的项目中创建新作品并完成初始配置' },
  { key: 'scriptWrite', label: '剧本', description: '编辑剧本、解析剧本及使用视频转绘' },
  { key: 'assetWrite', label: '资产', description: '编辑角色、场景、道具、音色及生成资产' },
  { key: 'storyboardWrite', label: '分镜', description: '解析分镜、编辑镜头、生成和提交视频' },
  { key: 'toolboxUse', label: '工具箱', description: '使用工具箱内的图片、视频、音频与 3D 生成功能' },
  { key: 'canvasWrite', label: '无限画布', description: '编辑画布节点、工作流并执行画布生成任务' },
  { key: 'admin', label: '账号与系统管理', description: '管理账号、服务配置及工作区结构' },
  { key: 'experience_distribution', label: '体验空间推广与归因', description: '个人体验空间的分享码、推广中心与佣金钱包能力' },
  { key: 'team_manage', label: '团队席位与邀请管理', description: '管理团队成员、席位与团队邀请码' },
  { key: 'distribution_ops', label: '分销运营审核', description: '访问 /ops/distribution 审核合作申请、提现打款与专票' },
]

export const ACCOUNT_FUNCTION_PERMISSION_DEFINITIONS = ACCOUNT_PERMISSION_DEFINITIONS.filter(
  (definition) =>
    definition.key !== 'read'
    && definition.key !== 'admin'
    && definition.key !== 'experience_distribution'
    && definition.key !== 'team_manage'
    && definition.key !== 'distribution_ops',
)

const ROLE_PERMISSIONS: Record<AccountRole, AccountPermission[]> = {
  super_admin: ['read', 'workCreate', 'projectCreate', 'scriptWrite', 'assetWrite', 'storyboardWrite', 'toolboxUse', 'canvasWrite', 'admin', 'team_manage'],
  admin: ['read', 'workCreate', 'projectCreate', 'scriptWrite', 'assetWrite', 'storyboardWrite', 'toolboxUse', 'canvasWrite', 'admin', 'team_manage'],
  personal: ['read', 'workCreate', 'projectCreate', 'scriptWrite', 'assetWrite', 'storyboardWrite', 'toolboxUse', 'canvasWrite', 'experience_distribution'],
  writer: ['read', 'projectCreate', 'scriptWrite', 'toolboxUse', 'canvasWrite'],
  asset: ['read', 'projectCreate', 'assetWrite', 'toolboxUse', 'canvasWrite'],
  storyboard: ['read', 'projectCreate', 'storyboardWrite', 'toolboxUse', 'canvasWrite'],
  reviewer: ['read'],
}

export const ALL_ACCOUNT_PERMISSIONS: AccountPermission[] = [
  'read',
  'workCreate',
  'projectCreate',
  'scriptWrite',
  'assetWrite',
  'storyboardWrite',
  'toolboxUse',
  'canvasWrite',
  'admin',
  'team_manage',
]
export const PERSONAL_ACCOUNT_PERMISSIONS: AccountPermission[] = [...ROLE_PERMISSIONS.personal]
export const DEFAULT_MEMBER_PERMISSIONS: AccountPermission[] = [
  'read',
  'projectCreate',
  'scriptWrite',
  'assetWrite',
  'storyboardWrite',
  'toolboxUse',
  'canvasWrite',
]

export function isAccountRole(value: unknown): value is AccountRole {
  return typeof value === 'string' && ACCOUNT_ROLES.includes(value as AccountRole)
}

export function isManagementRole(value: unknown): value is ManagementRole {
  return typeof value === 'string' && MANAGEMENT_ROLES.includes(value as ManagementRole)
}

export function isPersonalRole(value: unknown): value is 'personal' {
  return value === 'personal'
}

export function isWorkspaceOwnerRole(value: unknown): value is WorkspaceOwnerRole {
  return typeof value === 'string' && WORKSPACE_OWNER_ROLES.includes(value as WorkspaceOwnerRole)
}

export function isSubaccountRole(value: unknown): value is SubaccountRole {
  return typeof value === 'string' && SUBACCOUNT_ROLES.includes(value as SubaccountRole)
}

export function isAccountStatus(value: unknown): value is AccountStatus {
  return typeof value === 'string' && ACCOUNT_STATUSES.includes(value as AccountStatus)
}

export function isAccountPermission(value: unknown): value is AccountPermission {
  return typeof value === 'string' && ACCOUNT_PERMISSION_KEYS.includes(value as AccountPermission)
}

export function normalizeAccountRole(value: unknown): AccountRole {
  if (value === 'super_admin' || value === 'platform_admin' || value === 'owner') return 'super_admin'
  if (value === 'admin') return 'admin'
  if (value === 'personal' || value === 'personal_user') return 'personal'
  if (value === 'asset' || value === 'assetArtist') return 'asset'
  if (value === 'storyboard' || value === 'storyboardArtist') return 'storyboard'
  if (value === 'reviewer' || value === 'review') return 'reviewer'
  return 'writer'
}

export function isSuperAdminRole(value: unknown): value is 'super_admin' {
  return normalizeAccountRole(value) === 'super_admin'
}

export function defaultSubaccountRoleLabel(): string {
  return '创作成员'
}

function normalizePermissionList(value: unknown): AccountPermission[] {
  if (!Array.isArray(value)) return []
  const requested = new Set<AccountPermission>()
  for (const permission of value) {
    if (permission === 'creativeGenerate') {
      requested.add('toolboxUse')
      requested.add('canvasWrite')
      continue
    }
    if (isAccountPermission(permission)) requested.add(permission)
  }
  return ACCOUNT_PERMISSION_KEYS.filter((permission) => requested.has(permission))
}

/**
 * Historical role labels and permission JSON remain readable for old sessions,
 * but all active subaccounts now share the same creative capabilities.
 * Project creation and member management are authorized separately by the
 * workspace-wide projectLeader flag and project membership.
 */
export interface EffectivePermissionContext {
  accountLayer?: string | null
  billingOrigin?: string | null
  workspaceMode?: string | null
  workspaceSeatLimit?: number | null
  opsScopes?: unknown
}

export function effectiveAccountPermissions(
  role: unknown,
  assignedPermissions?: unknown,
  context?: EffectivePermissionContext,
): AccountPermission[] {
  void assignedPermissions
  const normalizedRole = normalizeAccountRole(role)
  const granted = new Set<AccountPermission>()
  const isPersonalLayer = normalizedRole === 'personal' || context?.accountLayer === 'personal_user'

  if (normalizedRole === 'super_admin') {
    for (const p of ALL_ACCOUNT_PERMISSIONS) granted.add(p)
  } else if (isPersonalLayer) {
    for (const p of PERSONAL_ACCOUNT_PERMISSIONS) granted.add(p)
    // Studio self-serve upgrade grants team seat management without exposing B2B prompt-studio/admin routes.
    if (context?.workspaceMode === 'team' && (context.workspaceSeatLimit ?? 1) > 1) {
      granted.add('team_manage')
    }
  } else if (normalizedRole === 'admin') {
    for (const p of ALL_ACCOUNT_PERMISSIONS) granted.add(p)
  } else {
    for (const p of DEFAULT_MEMBER_PERMISSIONS) granted.add(p)
  }

  if (Array.isArray(context?.opsScopes) && context.opsScopes.includes('distribution_ops')) {
    granted.add('distribution_ops')
  }

  return ACCOUNT_PERMISSION_KEYS.filter((permission) => granted.has(permission))
}

export function normalizeAccountPermissions(value: unknown): AccountPermission[] {
  return normalizePermissionList(value)
}

export function hasAccountPermissions(
  account: {
    role?: unknown
    permissions?: unknown
    accountLayer?: string | null
    billingOrigin?: string | null
    workspaceMode?: string | null
    workspaceSeatLimit?: number | null
    opsScopes?: unknown
  },
  required: readonly AccountPermission[],
): boolean {
  const granted = new Set(
    Array.isArray(account.permissions) && account.permissions.length > 0
      ? [
          ...effectiveAccountPermissions(account.role, account.permissions, account),
          ...normalizePermissionList(account.permissions).filter((p) => p === 'distribution_ops' || p === 'team_manage' || p === 'experience_distribution'),
        ]
      : effectiveAccountPermissions(account.role, account.permissions, account),
  )
  return required.every((permission) => granted.has(permission))
}

const READABLE_CONTENT_PREFIXES = [
  '/api/projects',
  '/api/novel-promotion',
  '/api/workflow',
  '/api/runs',
  '/api/tasks',
  '/api/assets',
  '/api/asset-hub',
  '/api/video-repaint',
  '/api/video-enhance',
  '/api/service-records',
  '/api/frameos',
  '/api/works',
  '/api/collaboration',
  '/api/creative/projects/collaboration',
  '/api/interactive',
  '/api/batch-workflow',
  '/api/billing',
  '/api/payments',
  '/api/storage',
  '/api/cos',
  '/api/files',
]

const ADMIN_PREFIXES = [
  '/api/admin/',
  '/api/user/api-config/test-',
  '/api/user/storage-config',
  '/api/user/seedance-assets-config',
  '/api/prompt-templates',
  '/api/super-agent',
]

const ASSET_PATH_PATTERNS = [
  /\/(?:assets?|asset-extraction|copy-from-global|cleanup-unselected-images)(?:\/|$)/,
  /\/(?:character|characters|character-profile|character-voice)(?:-|\/|$)/,
  /\/(?:location|locations)(?:-|\/|$)/,
  /\/(?:appearance|appearances)(?:-|\/|$)/,
  /\/(?:voice-analyze|voice-design|voice-generate|voice-mapping|speaker-voice)(?:\/|$)/,
  /\/(?:upload-asset-image|modify-asset-image|update-asset-label)(?:\/|$)/,
  /\/(?:select-character-image|select-location-image|update-appearance|update-location)(?:\/|$)/,
  /\/[^/]*(?:character|location|appearance|asset|voice|prop)[^/]*(?:\/|$)/,
]

const STORYBOARD_PATH_PATTERNS = [
  /\/[^/]*storyboard[^/]*(?:\/|$)/,
  /\/script-to-storyboard-stream(?:\/|$)/,
  /\/panel(?:-|\/|$)/,
  /\/(?:clips|timeline|photography-plan|insert-panel)(?:\/|$)/,
  /\/editor(?:\/|$)/,
  /\/(?:generate-image|generate-video|lip-sync)(?:\/|$)/,
  /\/(?:regenerate|undo-regenerate|update-prompt)(?:-|\/|$)/,
  /\/[^/]*(?:shot-prompt|shot-variants)[^/]*(?:\/|$)/,
  /\/(?:voice-lines|(?:export|download)-[^/]+|video-urls)(?:\/|$)/,
  /\/canvas(?:\/|$)/,
]

const SCRIPT_PATH_PATTERNS = [
  /\/episodes(?:\/|$)/,
  /\/(?:screenplay-conversion|story-to-script-stream|import-pipeline|analyze|analyze-global)(?:\/|$)/,
  /\/(?:split|split-by-markers)(?:\/|$)/,
  /\/ai-story-expand(?:\/|$)/,
]

function matchesAny(path: string, patterns: RegExp[]) {
  return patterns.some((pattern) => pattern.test(path))
}

export function requiredPermissionsForApiPath(
  pathname: string,
  method = 'GET',
): AccountPermission[] {
  const path = pathname.toLowerCase()
  const normalizedMethod = method.toUpperCase()

  if (path.startsWith('/api/ops/distribution')) return ['distribution_ops']
  if (path.startsWith('/api/invites')) return ['read']
  if (path.startsWith('/api/partner')) return ['experience_distribution']
  if (path.startsWith('/api/referral')) {
    if (
      path.startsWith('/api/referral/touch')
      || path.startsWith('/api/referral/preview')
      || path.startsWith('/api/referral/context')
    ) {
      return []
    }
    return ['experience_distribution']
  }
  if (path.startsWith('/api/team/invite-codes')) {
    if (
      path.startsWith('/api/team/invite-codes/preview')
      || path.startsWith('/api/team/invite-codes/accept')
    ) {
      return []
    }
    return ['team_manage']
  }

  if (path.startsWith('/api/user-preference')) return ['read']
  if (path.startsWith('/api/user/profile')) return ['read']
  if (path === '/api/system/update-check' || path === '/api/system/update-check/') return ['read']
  if (path === '/api/user/api-config' || path === '/api/user/api-config/') {
    return ['read']
  }
  if (path.startsWith('/api/admin/accounts') && !path.endsWith('/ops-scopes')) return ['team_manage']
  if (path.startsWith('/api/admin/activity')) return ['team_manage']
  if (path.startsWith('/api/admin/compute-ledger')) return ['team_manage']
  if (path.startsWith('/api/workspace/team-overview/seats')) return ['team_manage']
  if (path.startsWith('/api/workspace/team-overview')) return ['read']

  if (ADMIN_PREFIXES.some((prefix) => path.startsWith(prefix))) return ['admin']
  // Human assignment actions use object-level assignee/reviewer checks. Work and
  // project structure mutations remain management-account operations.
  if (
    path.startsWith('/api/collaboration/assignments')
    || path.startsWith('/api/creative/projects/collaboration/assignments')
  ) return ['read']
  if (normalizedMethod === 'GET' || normalizedMethod === 'HEAD' || normalizedMethod === 'OPTIONS') {
    return READABLE_CONTENT_PREFIXES.some((prefix) => path.startsWith(prefix)) ? ['read'] : []
  }

  if (path.startsWith('/api/compute-ledger')) return ['read']
  if (path.startsWith('/api/billing') || path.startsWith('/api/payments/')) {
    if (path.startsWith('/api/payments/webhooks/')) return []
    return ['read']
  }
  if (path.startsWith('/api/works')) return ['read']
  if (/\/api\/projects\/[^/]+\/(?:members|member-candidates)(?:\/|$)/.test(path)) return ['read']

  if (path.startsWith('/api/asset-hub') || path.startsWith('/api/assets')) return ['assetWrite']
  if (path.startsWith('/api/frameos/materials')) return ['assetWrite']
  if (path.startsWith('/api/frameos/character-voices')) return ['assetWrite']
  if (path.startsWith('/api/frameos/toolbox')) return ['toolboxUse']
  if (path.startsWith('/api/task-target-states') || path.startsWith('/api/tasks')) return ['read']
  if (/\/api\/projects\/[^/]+\/assets(?:\/|$)/.test(path)) return ['assetWrite']
  if (path.startsWith('/api/video-enhance')) return ['storyboardWrite']
  if (path.startsWith('/api/user/assistant/chat')) return ['read']
  if (path.startsWith('/api/user/ai-story-expand')) return ['scriptWrite']
  if (path.startsWith('/api/video-repaint')) return ['scriptWrite']

  if (path.startsWith('/api/novel-promotion')) {
    // Project settings are shared by active project participants. This exact
    // PATCH does not grant deletion or any other administrative route.
    if (normalizedMethod === 'PATCH' && /^\/api\/novel-promotion\/[^/]+\/?$/.test(path)) return ['read']
    // Exact cross-named routes must be classified before the broad patterns:
    // asset image regeneration contains “regenerate”, while panel materials
    // are storyboard bindings even though the path does not end in /panel.
    if (/\/regenerate-single-image(?:\/|$)/.test(path)) return ['assetWrite']
    if (/\/panels\/[^/]+\/materials(?:\/|$)/.test(path)) return ['storyboardWrite']
    if (matchesAny(path, STORYBOARD_PATH_PATTERNS)) return ['storyboardWrite']
    if (matchesAny(path, ASSET_PATH_PATTERNS)) return ['assetWrite']
    if (matchesAny(path, SCRIPT_PATH_PATTERNS)) return ['scriptWrite']
    return ['admin']
  }

  if (path.startsWith('/api/projects')) {
    if (/^\/api\/projects\/recycle-bin\/[^/]+\/restore\/?$/.test(path)) return ['read']
    if (/^\/api\/projects\/style-reference-analysis\/?$/.test(path)) return ['assetWrite']
    if (/^\/api\/projects\/?$/.test(path)) return normalizedMethod === 'POST' ? ['projectCreate'] : ['admin']
    // Cover editing and stage review are shared project participant actions.
    if (/^\/api\/projects\/[^/]+\/cover\/?$/.test(path)) return ['read']
    if (/^\/api\/projects\/[^/]+\/workflow-stage-review\/?$/.test(path)) return ['read']
    if (/^\/api\/projects\/[^/]+\/?$/.test(path)) return ['read']
    if (path.includes('/canvas')) return ['canvasWrite']
    return ['admin']
  }
  if (path.startsWith('/api/interactive')) {
    if (/^\/api\/interactive\/[^/]+\/?$/.test(path)) return ['canvasWrite']
    return ['projectCreate', 'canvasWrite']
  }
  if (path.startsWith('/api/workflow') || path.startsWith('/api/runs')) return ['read']
  if (path.startsWith('/api/batch-workflow')) {
    if (path.startsWith('/api/batch-workflow/skills')) return ['admin']
    if (path.startsWith('/api/batch-workflow/templates')) return ['admin']
    if (/^\/api\/batch-workflow\/runs\/[^/]+\/items\/[^/]+\/trial(?:\/|$)/.test(path)) return ['admin']
    if (path.startsWith('/api/batch-workflow/runs')) return ['canvasWrite']
    return ['admin']
  }

  if (path.startsWith('/api/auth/') || path.startsWith('/api/feedback') || path.startsWith('/api/payments/webhooks/')) return []
  return ['admin']
}
