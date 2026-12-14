import type { Session } from 'next-auth'
import { getServerSession } from 'next-auth/next'
import { redirect } from 'next/navigation'
import { authOptions } from '@/lib/auth'
import { isTeamMemberAccount } from '@/lib/account/hierarchy'

export default async function PartnerPage({
  params,
}: {
  params: Promise<{ locale: string }>
}) {
  const { locale } = await params
  const session = (await getServerSession(authOptions)) as Session | null
  if (!session?.user) {
    redirect(`/${locale}/auth/signin`)
  }
  if (session.user.role === 'super_admin') {
    redirect(`/${locale}/admin/accounts`)
  }
  if (!isTeamMemberAccount(session.user) && session.user.inviteIssuerEnabled) {
    redirect(`/${locale}/invites`)
  }
  redirect(`/${locale}/works`)
}
