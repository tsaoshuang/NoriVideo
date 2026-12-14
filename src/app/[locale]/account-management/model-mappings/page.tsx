import type { Session } from 'next-auth'
import { getServerSession } from 'next-auth/next'
import { redirect } from 'next/navigation'
import { FosTeamModelMappingsClient } from '@/components/frameos/FosTeamModelMappingsClient'
import { isPureB2bAdminAccount } from '@/lib/account/hierarchy'
import { authOptions } from '@/lib/auth'

export default async function TeamModelMappingsPage({
  params,
}: {
  params: Promise<{ locale: string }>
}) {
  const { locale } = await params
  const session = await getServerSession(authOptions) as Session | null

  if (!session?.user) redirect(`/${locale}/auth/signin`)
  if (session.user.role === 'super_admin') redirect(`/${locale}/admin/customer-models`)
  if (!isPureB2bAdminAccount(session.user)) redirect(`/${locale}/works`)

  return <FosTeamModelMappingsClient />
}
