import type { Session } from 'next-auth'
import { getServerSession } from 'next-auth/next'
import { redirect } from 'next/navigation'
import { FosStaffActivityClient } from '@/components/frameos/FosStaffActivityClient'
import { canAccessTeamWorkspaceManagement } from '@/lib/account/hierarchy'
import { authOptions } from '@/lib/auth'

export default async function StaffActivityPage({
  params,
}: {
  params: Promise<{ locale: string }>
}) {
  const { locale } = await params
  const session = await getServerSession(authOptions) as Session | null

  if (!session?.user) redirect(`/${locale}/auth/signin`)
  if (session.user.role === 'super_admin') redirect(`/${locale}/admin/accounts`)
  if (!canAccessTeamWorkspaceManagement(session.user)) redirect(`/${locale}/works`)

  return <FosStaffActivityClient />
}
