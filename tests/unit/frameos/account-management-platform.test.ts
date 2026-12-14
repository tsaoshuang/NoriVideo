import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

function readSource(relativePath: string) {
  return fs.readFileSync(path.join(process.cwd(), relativePath), 'utf8')
}

describe('three-level account management wiring', () => {
  it('keeps the platform Admin console separate from the LanmiaoTV shell', () => {
    const platformPage = readSource('src/app/[locale]/admin/accounts/page.tsx')
    const platform = readSource('src/components/admin/PlatformAdminAccountsClient.tsx')
    const subaccountsPage = readSource('src/app/[locale]/account-management/page.tsx')
    const subaccounts = readSource('src/components/frameos/FosAccountManagementClient.tsx')

    expect(platformPage).toContain('PlatformAdminAccountsClient')
    expect(platformPage).not.toContain('FosAccountManagementClient')
    expect(platform).not.toContain('<FosShell')
    expect(platform).toContain('PlatformAdminShell')
    expect(readSource('src/components/admin/PlatformAdminServicesClient.tsx')).toContain('PlatformAdminShell')
    expect(readSource('src/components/admin/PlatformAdminShell.tsx')).not.toContain('审核分配')
    expect(readSource('src/components/admin/PlatformAdminSignInClient.tsx')).not.toContain('审核分配')
    expect(readSource('src/app/[locale]/admin/reviewers/page.tsx')).toContain("`/${locale}/admin/accounts`")
    expect(platform).toContain('添加管理账号')
    expect(platform).toContain('allowAccountTypeChoice={false}')
    expect(subaccountsPage).toContain('FosAccountManagementClient')
    expect(subaccounts).toContain('<FosShell activeKey="accounts">')
    expect(subaccounts).toContain('添加子账号')
    expect(subaccounts).not.toContain('添加管理账号')
  })

  it('uses distinct login routes and redirects the platform Admin away from LanmiaoTV', () => {
    const normalSignIn = readSource('src/app/[locale]/auth/signin/page.tsx')
    const platformSignIn = readSource('src/components/admin/PlatformAdminSignInClient.tsx')
    const platformSignInPage = readSource('src/app/[locale]/admin/signin/page.tsx')
    const rootMiddleware = readSource('middleware.ts')
    const shell = readSource('src/components/frameos/FosShell.tsx')
    const legacyTeamRoute = readSource('src/app/[locale]/team/page.tsx')

    expect(normalSignIn).toContain("session?.user?.role === 'super_admin'")
    expect(normalSignIn).toContain('session?.user?.passwordChangeRequired')
    expect(normalSignIn).toContain('`/${locale}/auth/change-password`')
    expect(platformSignIn).toContain('session.user.passwordChangeRequired')
    expect(platformSignIn).toContain('`/${locale}/auth/change-password`')
    expect(normalSignIn).toContain('`/${locale}/admin/accounts`')
    expect(platformSignIn).toContain("session?.user?.role !== 'super_admin'")
    expect(platformSignIn).toContain('此入口仅供平台 Admin 使用')
    expect(normalSignIn).toContain('SURFACE_LOGIN_ERRORS.adminRequired')
    expect(platformSignIn).toContain('SURFACE_LOGIN_ERRORS.workspaceRequired')
    expect(platformSignIn).toContain('href={workspaceSignInUrl}')
    expect(platformSignInPage).toContain("process.env.PUBLIC_APP_URL || 'http://localhost:3000'")
    expect(rootMiddleware).toContain('isPlatformAdminPage(pathname)')
    expect(rootMiddleware).toContain("target.port = process.env.ADMIN_PUBLIC_PORT || '8080'")
    expect(shell).toContain("session?.user?.role === 'admin'")
    expect(shell).toContain("pathname: '/account-management'")
    expect(shell).toContain('团队管理')
    expect(shell).not.toContain("key: 'activity'")
    expect(readSource('src/components/frameos/FosAccountManagementClient.tsx')).toContain('<TeamManagementTabs active="members" />')
    expect(readSource('src/components/frameos/FosStaffActivityClient.tsx')).toContain('<TeamManagementTabs active="activity" />')
    expect(shell).toContain("router.replace({ pathname: '/admin/accounts' })")
    expect(legacyTeamRoute).toContain('`/${locale}/account-management`')
  })

  it('allows each level to create only its direct child account type', () => {
    const createRoute = readSource('src/app/api/admin/accounts/route.ts')

    expect(createRoute).toContain("operatorRole === 'super_admin' && accountType !== 'manager'")
    expect(createRoute).toContain('平台 Admin 只负责创建管理账号')
    expect(createRoute).toContain("operatorRole !== 'super_admin' && accountType !== 'subaccount'")
    expect(createRoute).toContain('管理账号只能创建自己工作区的角色子账号')
    expect(createRoute).toContain("parentAccountId: accountType === 'manager' ? actorId : managerId")
    expect(createRoute).toContain("workspaceOwnerId: accountType === 'manager' ? null : managerId")
  })

  it('uses one shared creative capability set and reserves project leadership for the manager', () => {
    const createRoute = readSource('src/app/api/admin/accounts/route.ts')
    const updateRoute = readSource('src/app/api/admin/accounts/[userId]/route.ts')
    const dialog = readSource('src/components/frameos/FosAccountManagementParts.tsx')
    const schema = readSource('prisma/schema.prisma')

    expect(schema).toMatch(/projectLeader\s+Boolean\s+@default\(false\)/)
    expect(createRoute).toContain('readRoleLabel(body.roleLabel')
    expect(createRoute).not.toContain('readSubaccountPermissions(body.permissions')
    expect(createRoute).toContain('projectLeader')
    expect(updateRoute).toContain('changedProjectLeader')
    expect(updateRoute).not.toContain('changedPermissions')
    expect(dialog).toContain('统一创作能力')
    expect(dialog).toContain('draft.projectLeader')
    expect(dialog).not.toContain('快捷权限模板（可选）')
    expect(dialog).not.toContain('ACCOUNT_FUNCTION_PERMISSION_DEFINITIONS.map')
    expect(dialog).not.toContain('未勾选功能区时仍可查看，但不能编辑或发起生成')
  })

  it('uses 角色 consistently in user-facing account and collaboration copy', () => {
    const sources = [
      'src/components/frameos/FosAuthShell.tsx',
      'src/components/frameos/FosAccountManagementParts.tsx',
      'src/components/frameos/CreateProjectDialog.tsx',
      'src/components/admin/PlatformAdminServicesClient.tsx',
      'src/components/admin/PlatformAdminSignInClient.tsx',
      'src/app/[locale]/auth/signin/page.tsx',
      'src/app/[locale]/auth/signup/page.tsx',
      'src/app/api/auth/register/route.ts',
    ].map(readSource)

    for (const source of sources) expect(source).not.toContain('岗位')
    expect(sources.join('\n')).toContain('角色')
    expect(sources.join('\n')).toContain('项目成员')
  })

  it('returns child details only to their owning management account', () => {
    const createRoute = readSource('src/app/api/admin/accounts/route.ts')

    expect(createRoute).toContain("subaccounts: operatorRole !== 'super_admin' ? subaccounts : []")
    expect(createRoute).toContain('subaccountCount: subaccounts.length')
    expect(createRoute).toContain("where: operatorRole === 'super_admin'")
    expect(createRoute).toContain("workspaceTeamProfile: { is: { mode: 'team' } }")
    expect(createRoute).toContain('parentAccountId: actorId')
  })

  it('allows update and delete only across one direct hierarchy edge', () => {
    const updateRoute = readSource('src/app/api/admin/accounts/[userId]/route.ts')

    expect(updateRoute).toContain("targetRole === 'admin' && target.parentAccountId === operatorId")
    expect(updateRoute).toContain('isDirectSubaccountOf(target, operatorId)')
    expect(updateRoute).toContain('账号归属不能在此修改')
    expect(updateRoute).toContain('平台 Admin 只能管理自己创建的管理账号')
    expect(updateRoute).toContain('管理账号只能管理自己工作区内的角色子账号')
    expect(updateRoute).toContain('请先由该管理账号清理后再删除')
    expect(updateRoute).not.toContain('只有平台 Admin 可以转移角色子账号')
  })

  it('binds subaccounts to the management account data scope', () => {
    const auth = readSource('src/lib/api-auth.ts')
    expect(auth).toContain('const isOwnerRole = isWorkspaceOwnerRole(role)')
    expect(auth).toContain('isOwnerRole ? user.id : (user.workspaceOwnerId || user.id)')
    expect(auth).toContain('session.user.id = session.user.workspaceOwnerId')
  })

  it('uses the billing wallet as the single point-balance source at both levels', () => {
    const schema = readSource('prisma/schema.prisma')
    const shell = readSource('src/components/frameos/FosShell.tsx')
    const balance = readSource('src/hooks/common/useAccountBalance.ts')
    const platform = readSource('src/components/admin/PlatformAdminAccountsClient.tsx')
    const subaccounts = readSource('src/components/frameos/FosAccountManagementClient.tsx')
    const createRoute = readSource('src/app/api/admin/accounts/route.ts')

    expect(schema).toMatch(/coinCredits\s+Int\s+@default\(0\)/)
    expect(schema).toMatch(/pointCredits\s+Int\s+@default\(0\)/)
    expect(shell).toContain('useAccountBalance')
    expect(balance).toContain('normalizeAccountPointCredit(session?.user?.pointCredits)')
    expect(balance).toContain("apiFetch('/api/user/balance'")
    expect(platform).toContain('credits: AccountCredits')
    expect(subaccounts).toContain('credits: AccountCredits')
    expect(createRoute).toContain('coinCredits: 0')
    expect(createRoute).toContain('tx.userBalance.create')
    expect(createRoute).not.toContain('pointCredits: 0')
  })

  it('lets platform Admin recharge a manager and previews the accumulated balance', () => {
    const platform = readSource('src/components/admin/PlatformAdminAccountsClient.tsx')
    const dialog = readSource('src/components/frameos/FosAccountManagementParts.tsx')
    const route = readSource('src/app/api/admin/accounts/[userId]/credits/route.ts')
    const ledger = readSource('src/lib/billing/credit-ledger.ts')

    expect(platform).toContain("operation=\"recharge\"")
    expect(platform).toContain("operation: 'recharge', points, note, idempotencyKey: rechargeRequestKey")
    expect(dialog).toContain('充值后余额')
    expect(dialog).toContain('currentTargetPoints + parsedPoints')
    expect(route).toContain('rechargeAccountPoints(target.id, points')
    expect(ledger).toContain('update: { balance: { increment: amountCny } }')
  })

  it('records actor-level billed amounts and aggregates each manager workspace by model type', () => {
    const createRoute = readSource('src/app/api/admin/accounts/route.ts')
    const usageRuntime = readSource('src/lib/platform-services/usage.ts')
    const platform = readSource('src/components/admin/PlatformAdminAccountsClient.tsx')
    const subaccounts = readSource('src/components/frameos/FosAccountManagementClient.tsx')

    expect(usageRuntime).toContain('getLogContext().userId')
    expect(createRoute).toContain('prisma.usageCost.groupBy')
    expect(createRoute).toContain('addModelUsage(')
    expect(createRoute).toContain('usageAccounts.map')
    expect(platform).toContain('模型用量（金额）')
    expect(platform).toContain('usage.byType')
    expect(platform).toContain('formatUsageMoney(row.cost)')
    expect(platform).not.toContain('Token 用量（工作区合计）')
    expect(subaccounts).toContain('account.usage.byType')
    expect(subaccounts).toContain('formatUsageMoney(row.cost)')
  })

  it('lets a manager permanently remove a child without cascading team data', () => {
    const updateRoute = readSource('src/app/api/admin/accounts/[userId]/route.ts')
    const subaccounts = readSource('src/components/frameos/FosAccountManagementClient.tsx')

    expect(updateRoute).toContain('permanentlyRemoveSubaccount(current)')
    expect(updateRoute).toContain("status: DELETED_ACCOUNT_STATUS")
    expect(updateRoute).toContain('preservedWorkspaceData: true')
    expect(updateRoute).toContain('tx.workMember.deleteMany')
    expect(updateRoute).toContain('tx.projectMember.deleteMany')
    expect(subaccounts).toContain('title="删除子账号"')
    expect(subaccounts).toContain("deletingId === account.id ? '删除中…' : '删除'")
    expect(subaccounts).toContain('sticky right-0')
  })

  it('lets both management levels cap a child account daily usage', () => {
    const createRoute = readSource('src/app/api/admin/accounts/route.ts')
    const updateRoute = readSource('src/app/api/admin/accounts/[userId]/route.ts')
    const management = readSource('src/lib/account/management.ts')
    const dialog = readSource('src/components/frameos/FosAccountManagementParts.tsx')
    const platform = readSource('src/components/admin/PlatformAdminAccountsClient.tsx')
    const subaccounts = readSource('src/components/frameos/FosAccountManagementClient.tsx')
    const balanceRoute = readSource('src/app/api/user/balance/route.ts')

    // 账号读接口带回上限与今日用量，创建与更新接口都能写入上限。
    expect(management).toContain('dailyPointLimit: true')
    expect(management).toContain('dailyLimitPoints: normalizeDailyPointLimit(account.dailyPointLimit)')
    expect(createRoute).toContain('dailyPointLimit')
    expect(createRoute).toContain('getDailyUsageSnapshotMap')
    expect(createRoute).toContain('usageToday: dailyUsageFor(')
    expect(updateRoute).toContain('dailyPointLimitProvided')
    expect(updateRoute).toContain('...(dailyPointLimitProvided ? { dailyPointLimit } : {})')
    // 两个入口共用同一个编辑弹窗与用量单元格。
    expect(dialog).toContain('每日用量上限（积分）')
    expect(dialog).toContain('export function DailyUsageCell')
    expect(platform).toContain('DailyUsageCell usage={manager.usageToday}')
    expect(subaccounts).toContain('DailyUsageCell usage={account.usageToday}')
    // 被限制的账号在余额接口里能看到自己的今日额度。
    expect(balanceRoute).toContain('dailyLimitPoints: dailyUsage.limitPoints')
  })
  it('lets each subaccount choose unlimited auto top-up or allocated-only points', () => {
    const schema = readSource('prisma/schema.prisma')
    const pointMode = readSource('src/lib/billing/point-mode.ts')
    const createRoute = readSource('src/app/api/admin/accounts/route.ts')
    const updateRoute = readSource('src/app/api/admin/accounts/[userId]/route.ts')
    const management = readSource('src/lib/account/management.ts')
    const dialog = readSource('src/components/frameos/FosAccountManagementParts.tsx')
    const subaccounts = readSource('src/components/frameos/FosAccountManagementClient.tsx')
    const balanceRoute = readSource('src/app/api/user/balance/route.ts')
    const ledger = readSource('src/lib/billing/ledger.ts')
    const dailyLimit = readSource('src/lib/billing/daily-limit.ts')

    // 默认无限积分：成员不足时由管理账号自动补足。
    expect(schema).toMatch(/pointMode\s+String\s+@default\("unlimited"\)\s+@db\.VarChar\(16\)/)
    expect(pointMode).toContain("export const DEFAULT_POINT_MODE: PointMode = 'unlimited'")
    expect(createRoute).toContain('DEFAULT_POINT_MODE')
    expect(createRoute).toContain('积分方式仅适用于子账号。')
    expect(createRoute).toContain('无效的积分方式。')
    expect(updateRoute).toContain('积分方式仅适用于子账号。')
    expect(updateRoute).toContain('changedPointMode')
    expect(management).toContain('pointMode: true')
    expect(management).toContain('normalizePointMode(account.pointMode)')
    // 两个入口共用同一组单选卡片，默认选“无限积分”。
    expect(dialog).toContain('data-testid={`account-point-mode-${option.value}`}')
    expect(dialog).toContain("title: '无限积分'")
    expect(dialog).toContain("title: '分配积分'")
    // 列表行与账本都展示成员的积分方式。
    expect(subaccounts).toContain("account.pointMode === 'allocated' ? '分配积分' : '无限积分'")
    expect(subaccounts).toContain('成员可用积分合计')
    // 余额接口只下发身份与模式，不泄露管理账号钱包金额。
    expect(balanceRoute).toContain('pointMode: spendable.pointMode')
    expect(balanceRoute).toContain('creditAvailable')
    // 自动补足在同一事务里按冻结钱包锁定并写入 auto_allocate 记账。
    expect(ledger).toContain('reserveWithAutoFund')
    expect(ledger).toContain("operation: 'auto_allocate'")
    expect(ledger).toContain('FOR UPDATE')
    // 每日额度归属：切换前按 quotaUserId 归到成员，切换后直接记在成员钱包。
    expect(dailyLimit).toContain('auto_allocate_* rows are never `consume`')
  })

  it('allows individual and bulk allocations while retaining daily usage limits', () => {
    const subaccounts = readSource('src/components/frameos/FosAccountManagementClient.tsx')
    const route = readSource('src/app/api/admin/accounts/[userId]/credits/route.ts')
    const bulkRoute = readSource('src/app/api/admin/accounts/bulk-credits/route.ts')
    const dialog = readSource('src/components/frameos/FosAccountManagementParts.tsx')
    expect(subaccounts).toContain('>设置额度</button>')
    expect(subaccounts).toContain('个人积分')
    expect(subaccounts).toContain("openCreditOperation('allocate'")
    expect(subaccounts).toContain('data-testid="bulk-allocate-open"')
    expect(subaccounts).toContain('data-testid="account-select-all"')
    expect(dialog).toContain('BulkAllocateDialog')
    expect(dialog).toContain('data-testid="bulk-allocate-submit"')
    expect(route).toContain('allocateAccountPoints(')
    expect(bulkRoute).toContain('requireUserAuth()')
    expect(bulkRoute).toContain('allocateAccountPointsBulk(')
    expect(bulkRoute).toContain('isDirectSubaccountOf(target, operatorId)')
  })
})
