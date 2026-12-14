import { TeamJoinClient } from '@/components/team/TeamJoinClient'

export default async function TeamJoinPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>
}) {
  const sp = searchParams ? await searchParams : {}
  const initialCode = typeof sp.code === 'string' ? sp.code.trim() : ''
  return <TeamJoinClient initialCode={initialCode} />
}
