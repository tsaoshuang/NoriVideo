import type { Session } from 'next-auth'
import { getServerSession } from 'next-auth/next'
import { redirect } from 'next/navigation'
import { authOptions } from '@/lib/auth'
import { isPersonalUserAccount } from '@/lib/account/hierarchy'
import { PartnerApplyClient } from '@/components/partner/PartnerApplyClient'

export default async function PartnerApplyPage({
  params,
}: {
  params: Promise<{ locale: string }>
}) {
  const { locale } = await params
  const session = (await getServerSession(authOptions)) as Session | null
  if (!session?.user) {
    redirect(`/${locale}/auth/signin?callbackUrl=${encodeURIComponent(`/${locale}/partner/apply`)}`)
  }
  if (!isPersonalUserAccount(session.user)) {
    redirect(`/${locale}/works`)
  }
  return <PartnerApplyClient />
}
