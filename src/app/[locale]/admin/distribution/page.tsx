import type { Session } from 'next-auth'
import { getServerSession } from 'next-auth/next'
import { redirect } from 'next/navigation'
import { authOptions } from '@/lib/auth'
import { PlatformAdminShell } from '@/components/admin/PlatformAdminShell'

export default async function AdminDistributionPage({
  params,
}: {
  params: Promise<{ locale: string }>
}) {
  const { locale } = await params
  const session = (await getServerSession(authOptions)) as Session | null
  if (!session?.user) {
    redirect(`/${locale}/admin/signin`)
  }
  if (session.user.role !== 'super_admin') {
    redirect(`/${locale}/works`)
  }

  const publicAppUrl = (process.env.PUBLIC_APP_URL || 'http://localhost:3000').replace(/\/+$/, '')
  const opsUrl = `${publicAppUrl}/${locale}/ops/distribution`

  return (
    <PlatformAdminShell
      active="accounts"
      eyebrow="架构迁移说明"
      title="分销运营域已独立至主站 /ops/distribution"
      description="为保持 :8080 平台最高管理后台纯粹聚焦底层服务与 B2B 团队管理，分销合作审核、机构签约与提现打款已整体迁移至独立运营域。"
    >
      <section className="nori-admin-panel p-6 space-y-4">
        <h2 className="text-[15px] font-semibold text-white">如何访问新的分销运营审核后台</h2>
        <ol className="list-decimal pl-5 space-y-2 text-[13px] text-white/75">
          <li>在「B2B 账号与积分」页面点击右上角「运营专员授权」，为专职运营账号开启 <code className="font-mono text-white">distribution_ops</code> 权限。</li>
          <li>使用该运营专员账号登录主站，从右上角头像菜单最底部进入「分销运营审核」，或直接访问 <code className="font-mono text-white">{opsUrl}</code>。</li>
          <li>原 <code className="font-mono text-white">/api/admin/distribution/*</code> 接口已按安全策略下线并返回 <code className="font-mono text-white">410 Gone</code>，所有审核操作统一受零自审与审计日志保护。</li>
        </ol>
      </section>
    </PlatformAdminShell>
  )
}
