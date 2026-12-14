import type { Session } from 'next-auth'
import { getServerSession } from 'next-auth/next'
import { redirect } from 'next/navigation'
import { authOptions } from '@/lib/auth'
import { PlatformAdminPaymentsClient } from '@/components/admin/PlatformAdminPaymentsClient'

export default async function AdminPaymentsPage({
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
  return <PlatformAdminPaymentsClient />
}
