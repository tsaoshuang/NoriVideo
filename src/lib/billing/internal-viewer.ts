import { getPlatformServiceConfigResponse } from '@/lib/platform-services/config'
import { isInternalModelViewer, viewerContextFromSession } from '@/lib/platform-services/model-selection'

export function isInternalBillingViewer(session?: {
  user?: {
    id: string
    actorId?: string | null
    workspaceOwnerId?: string | null
    role?: string | null
  } | null
} | null): boolean {
  if (!session?.user) return false
  if (session.user.role === 'super_admin') return true
  try {
    return isInternalModelViewer(
      getPlatformServiceConfigResponse(),
      viewerContextFromSession({ user: session.user }),
    )
  } catch {
    return false
  }
}
