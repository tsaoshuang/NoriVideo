import type { Session } from 'next-auth'
import { getServerSession } from 'next-auth/next'
import { redirect } from 'next/navigation'
import { authOptions } from '@/lib/auth'
import { BillingCenterClient } from '@/components/billing/BillingCenterClient'

export default async function BillingPage({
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
    redirect(`/${locale}/admin/payments`)
  }
  return <BillingCenterClient />
}
