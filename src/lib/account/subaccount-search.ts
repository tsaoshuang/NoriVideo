/**
 * 团队管理「成员与积分」「工作监督」共用的子账号搜索辅助工具。
 * 支持按用户名、账号 ID、身份（项目组长 / 创作成员）、状态（启用 / 停用）与积分方式多关键词筛选。
 */

export interface SubaccountSearchable {
  id?: string
  userId?: string
  username?: string
  name?: string
  projectLeader?: boolean
  status?: string
  pointMode?: string | null
}

/** Build a lowercase searchable text index for a workspace subaccount item. */
export function buildSubaccountSearchText(account: SubaccountSearchable): string {
  const parts: string[] = []
  if (account.username) parts.push(account.username)
  if (account.name) parts.push(account.name)
  if (account.id) parts.push(account.id)
  if (account.userId) parts.push(account.userId)
  if (account.projectLeader === true) parts.push('项目组长 组长 leader')
  else if (account.projectLeader === false) parts.push('创作成员 成员 member')
  if (account.status === 'active') parts.push('启用 正常 active')
  else if (account.status === 'disabled') parts.push('停用 禁用 disabled')
  if (account.pointMode === 'allocated') parts.push('分配积分 allocated')
  else if (account.pointMode === 'unlimited') parts.push('无限积分 unlimited')
  return parts.join(' ').toLowerCase()
}

/** Filter subaccounts by space-separated search tokens (case-insensitive AND match). */
export function filterSubaccountsByQuery<T extends SubaccountSearchable>(
  accounts: readonly T[],
  query: string,
): T[] {
  const normalized = query.trim().toLowerCase()
  if (!normalized) return [...accounts]
  const tokens = normalized.split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return [...accounts]
  return accounts.filter((account) => {
    const haystack = buildSubaccountSearchText(account)
    return tokens.every((token) => haystack.includes(token))
  })
}
