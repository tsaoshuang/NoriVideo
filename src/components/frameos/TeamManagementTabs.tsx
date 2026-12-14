'use client'

import { Link } from '@/i18n/navigation'

export function TeamManagementTabs({ active }: { active: 'members' | 'activity' | 'ledger' | 'models' }) {
  const tabs = [
    { key: 'members' as const, label: '成员与积分', href: '/account-management' },
    { key: 'models' as const, label: '子账号模型映射', href: '/account-management/model-mappings' },
    { key: 'activity' as const, label: '工作监督', href: '/account-management/activity' },
    { key: 'ledger' as const, label: '算力账本', href: '/account-management/ledger' },
  ]
  return (
    <nav className="fos-seg team-management-tabs mb-5" aria-label="团队管理标签" data-testid="team-management-tabs">
      {tabs.map((tab) => (
        <Link
          key={tab.key}
          href={{ pathname: tab.href }}
          className={`fos-seg-opt inline-flex items-center${active === tab.key ? ' active' : ''}`}
          aria-current={active === tab.key ? 'page' : undefined}
        >
          <span>{tab.label}</span>
        </Link>
      ))}
    </nav>
  )
}
