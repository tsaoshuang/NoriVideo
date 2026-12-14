import type { Session } from 'next-auth'
import { getServerSession } from 'next-auth/next'
import { redirect } from 'next/navigation'
import { authOptions } from '@/lib/auth'
import { isTeamMemberAccount } from '@/lib/account/hierarchy'
import { prisma } from '@/lib/prisma'
import { InviteIssuerPortalClient } from '@/components/invites/InviteIssuerPortalClient'

export default async function InvitesPage({
  params,
}: {
  params: Promise<{ locale: string }>
}) {
  const { locale } = await params
  const session = (await getServerSession(authOptions)) as Session | null
  if (!session?.user) {
    redirect(`/${locale}/auth/signin?callbackUrl=${encodeURIComponent(`/${locale}/invites`)}`)
  }
  if (session.user.role === 'super_admin') {
    redirect(`/${locale}/admin/accounts`)
  }
  if (isTeamMemberAccount(session.user)) {
    redirect(`/${locale}/works`)
  }

  const userId = session.user.id
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { inviteIssuerEnabled: true },
  })
  const hasAccess =
    Boolean(user?.inviteIssuerEnabled)
    || (await prisma.platformAccessInviteCode.count({ where: { issuerUserId: userId } })) > 0

  if (!hasAccess) {
    redirect(`/${locale}/works`)
  }

  return <InviteIssuerPortalClient />
}
