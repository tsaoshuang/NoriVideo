import { BatchWorkflowClient } from '@/components/batch-workflow/BatchWorkflowClient'
import { hasAccountPermissions, isManagementRole, normalizeAccountRole } from '@/lib/account/permissions'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { isCaoshuangSkillPublisher } from '@/lib/batch-workflow/service'

async function resolveWorkflowPermissions(): Promise<{
  canManageSkills: boolean
  canPromotePlatformDefaults: boolean
}> {
  const auth = await requireUserAuth()
  if (isErrorResponse(auth)) {
    return { canManageSkills: false, canPromotePlatformDefaults: false }
  }
  const { user } = auth.session
  const canManageSkills =
    isManagementRole(normalizeAccountRole(user.role)) && hasAccountPermissions(user, ['admin'])
  const canPromotePlatformDefaults = isCaoshuangSkillPublisher({
    id: user.id,
    actorId: user.actorId,
    workspaceOwnerId: user.workspaceOwnerId,
    name: user.name,
    role: user.role,
  })
  return { canManageSkills, canPromotePlatformDefaults }
}

export default async function ProjectBatchWorkflowPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>
  searchParams?: Promise<{ studio?: string | string[] }>
}) {
  const [{ projectId }, permissions, resolvedSearchParams] = await Promise.all([
    params,
    resolveWorkflowPermissions(),
    searchParams ? searchParams.catch(() => ({})) : Promise.resolve({}),
  ])
  const studio = (resolvedSearchParams as { studio?: string | string[] }).studio
  const initialOpenStudio = studio === 'skills' || (Array.isArray(studio) && studio.includes('skills'))
  return (
    <BatchWorkflowClient
      projectId={projectId}
      canManageSkills={permissions.canManageSkills}
      canPromotePlatformDefaults={permissions.canPromotePlatformDefaults}
      initialOpenStudio={initialOpenStudio}
    />
  )
}
