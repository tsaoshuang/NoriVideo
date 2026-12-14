import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireProjectAuthLight, isErrorResponse } from '@/lib/api-auth'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { resolveAnalysisModel } from '@/lib/workers/handlers/resolve-analysis-model'
import { getPlatformServiceConfigResponse } from '@/lib/platform-services/config'
import { resolveModelKeyForViewer, viewerContextFromSession } from '@/lib/platform-services/model-selection'
import { runExportPreflightReview } from '@/lib/novel-promotion/export-preflight-review'

function readText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export const POST = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> },
) => {
  const { projectId } = await context.params
  const body = await request.json().catch(() => ({}))
  const episodeId = readText(body?.episodeId)
  // BILL-062: Bound exportTarget length to prevent prompt bloat / overage abuse
  const rawExportTarget = readText(body?.exportTarget)
  if (rawExportTarget.length > 200) {
    throw new ApiError('INVALID_PARAMS', { message: 'exportTarget 长度不能超过 200 个字符。' })
  }
  const exportTarget = rawExportTarget || (episodeId ? 'episode delivery package' : 'project delivery package')

  const authResult = await requireProjectAuthLight(projectId)
  if (isErrorResponse(authResult)) return authResult
  const { session } = authResult

  const novelData = await prisma.novelPromotionProject.findUnique({
    where: { projectId },
    include: {
      characters: true,
      locations: {
        include: {
          images: {
            orderBy: { imageIndex: 'asc' },
          },
        },
      },
      episodes: {
        where: episodeId ? { id: episodeId } : undefined,
        orderBy: { episodeNumber: 'asc' },
        include: {
          voiceLines: {
            orderBy: { lineIndex: 'asc' },
          },
          storyboards: {
            orderBy: { createdAt: 'asc' },
            include: {
              clip: true,
              panels: {
                orderBy: { panelIndex: 'asc' },
              },
            },
          },
        },
      },
    },
  })
  if (!novelData) {
    throw new ApiError('NOT_FOUND')
  }
  if (episodeId && novelData.episodes.length === 0) {
    throw new ApiError('NOT_FOUND')
  }

  const requestedModel = readText(body?.model)
  let authorizedInputModel: string | undefined
  if (requestedModel) {
    const platformConfig = getPlatformServiceConfigResponse()
    const modelAccess = resolveModelKeyForViewer(
      platformConfig,
      requestedModel,
      'llm',
      viewerContextFromSession(session),
    )
    if (!modelAccess.allowed) {
      throw new ApiError('INVALID_PARAMS', { message: modelAccess.reason || '当前文本模型不可用。' })
    }
    authorizedInputModel = modelAccess.modelKey
  }
  const model = await resolveAnalysisModel({
    userId: session.user.id,
    inputModel: authorizedInputModel,
    projectAnalysisModel: novelData.analysisModel,
  })
  const result = await runExportPreflightReview({
    userId: session.user.id,
    projectId,
    model,
    locale: request.nextUrl.searchParams.get('locale') === 'en' ? 'en' : 'zh',
    input: {
      exportTarget,
      episodes: novelData.episodes,
      characters: novelData.characters,
      locations: novelData.locations,
    },
  })

  return NextResponse.json({
    success: true,
    model,
    review: result.review,
    promptPayload: result.promptPayload,
    reasoning: result.reasoning,
  })
})

