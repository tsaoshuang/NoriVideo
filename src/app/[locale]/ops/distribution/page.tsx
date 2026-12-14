import type { Session } from 'next-auth'
import { getServerSession } from 'next-auth/next'
import { redirect } from 'next/navigation'
import { authOptions } from '@/lib/auth'
import { hasOpsScope } from '@/lib/account/hierarchy'
import { OpsDistributionClient } from '@/components/ops/OpsDistributionClient'

export default async function OpsDistributionPage({
  params,
}: {
  params: Promise<{ locale: string }>
}) {
  const { locale } = await params
  const session = (await getServerSession(authOptions)) as Session | null
  if (!session?.user) {
    redirect(`/${locale}/auth/signin?callbackUrl=${encodeURIComponent(`/${locale}/ops/distribution`)}`)
  }
  if (!hasOpsScope(session.user, 'distribution_ops')) {
    redirect(`/${locale}/works`)
  }

  return <OpsDistributionClient />
}
