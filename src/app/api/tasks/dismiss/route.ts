import { NextRequest, NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { requireUserAuth, isErrorResponse } from '@/lib/api-auth'
import { findHiddenProjectIds } from '@/lib/collaboration/access'
import { prisma } from '@/lib/prisma'
import { dismissFailedTasks } from '@/lib/task/service'

export const POST = apiHandler(async (request: NextRequest) => {
    const authResult = await requireUserAuth()
    if (isErrorResponse(authResult)) return authResult
    const { session } = authResult

    const body = await request.json()
    const { taskIds } = body as { taskIds?: string[] }

    if (!Array.isArray(taskIds) || taskIds.length === 0) {
        throw new ApiError('INVALID_PARAMS')
    }

    if (taskIds.length > 200) {
        throw new ApiError('INVALID_PARAMS')
    }

    const candidateTasks = await prisma.task.findMany({
        where: {
            id: { in: taskIds },
            userId: session.user.id,
            status: 'failed',
        },
        select: { projectId: true },
    })
    const hiddenProjectIds = await findHiddenProjectIds(session, candidateTasks.map((task) => task.projectId))

    const count = await dismissFailedTasks(taskIds, session.user.id, hiddenProjectIds)

    return NextResponse.json({ success: true, dismissed: count })
})
