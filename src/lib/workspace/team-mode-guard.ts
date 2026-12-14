import { ApiError } from '@/lib/api-errors'

export function requireTeamWorkspaceMode(session: {
  user?: {
    workspaceMode?: 'personal' | 'team'
  } | null
}) {
  if (session?.user?.workspaceMode === 'personal') {
    throw new ApiError('FORBIDDEN', {
      code: 'TEAM_MODE_REQUIRED',
      message: '该功能仅支持团队版，请升级 Studio 团队版解锁多人协作。',
    })
  }
}
