import type { Metadata } from 'next'
import type { Session } from 'next-auth'
import { getServerSession } from 'next-auth/next'
import { headers } from 'next/headers'
import { redirect } from '@/i18n/navigation'
import { authOptions } from '@/lib/auth'
import { resolveAppSurface, resolveRequestSurface } from '@/lib/app-surface'
import { AUTHENTICATED_HOME_PATHNAME } from '@/lib/home/default-route'

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params
  return locale === 'en'
    ? { title: 'LanmiaoTV · Stories that leap off the screen', description: 'An AI anime studio for creative teams: script, characters, storyboards and final cut on one infinite canvas.' }
    : { title: 'LanmiaoTV · 让故事跃然屏上', description: '给创作团队的 AI 动漫制作工作台：剧本、角色、分镜到成片，在一块无限画布上完成。' }
}

export default async function Home({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>
  searchParams?: Promise<Record<string, string | string[] | undefined>>
}) {
  const { locale } = await params
  const resolvedSearch = searchParams ? await searchParams : {}
  const requestHeaders = await headers()
  const adminSurface = resolveAppSurface() === 'admin' || (
    resolveAppSurface() === 'combined' && resolveRequestSurface({
      host: requestHeaders.get('host'),
      forwardedHost: requestHeaders.get('x-forwarded-host'),
      forwardedPort: requestHeaders.get('x-forwarded-port'),
    }, process.env.ADMIN_PUBLIC_PORT || '8080') === 'admin'
  )
  const session = await getServerSession(authOptions) as Session | null
  if (adminSurface) {
    redirect({
      href: session?.user?.role === 'super_admin' ? '/admin/accounts' : '/admin/signin',
      locale,
    })
  }
  const query: Record<string, string> = {}
  if (typeof resolvedSearch.s === 'string' && resolvedSearch.s.trim()) {
    query.s = resolvedSearch.s.trim()
  }
  if (typeof resolvedSearch.ref === 'string' && resolvedSearch.ref.trim()) {
    query.ref = resolvedSearch.ref.trim()
  }
  if (typeof resolvedSearch.invite === 'string' && resolvedSearch.invite.trim()) {
    query.invite = resolvedSearch.invite.trim()
  }
  if (typeof resolvedSearch.code === 'string' && resolvedSearch.code.trim()) {
    query.code = resolvedSearch.code.trim()
  }
  const targetPathname = session?.user ? AUTHENTICATED_HOME_PATHNAME : '/auth/signin'
  if (Object.keys(query).length > 0) {
    redirect({ href: { pathname: targetPathname, query }, locale })
  }
  redirect({ href: targetPathname, locale })
}
