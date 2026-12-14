import { NextRequest, NextResponse } from 'next/server'
import { requireProjectAuthLight, isErrorResponse } from '@/lib/api-auth'
import { apiHandler, ApiError, getRequestId } from '@/lib/api-errors'
import { submitTask } from '@/lib/task/submitter'
import { resolveRequiredTaskLocale } from '@/lib/task/resolve-locale'
import { TASK_TYPE } from '@/lib/task/types'
import { buildDefaultTaskBillingInfo } from '@/lib/billing'
import { withTaskUiPayload } from '@/lib/task/ui-payload'
import { getProjectModelConfig, buildImageBillingPayload } from '@/lib/config-service'
import {
  hasCharacterAppearanceOutput,
  hasLocationImageOutput
} from '@/lib/task/has-output'
import { prisma } from '@/lib/prisma'
import { PRIMARY_APPEARANCE_INDEX } from '@/lib/constants'
import { decodeImageUrlsFromDb } from '@/lib/contracts/image-urls-contract'

function toNumber(value: unknown) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

export const POST = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> },
) => {
  const { projectId } = await context.params

  const authResult = await requireProjectAuthLight(projectId)
  if (isErrorResponse(authResult)) return authResult
  const { session } = authResult

  const body = await request.json()
  const locale = resolveRequiredTaskLocale(request, body)
  const type = typeof body?.type === 'string' ? body.type.trim() : ''
  const id = typeof body?.id === 'string' ? body.id.trim() : ''
  const appearanceId = typeof body?.appearanceId === 'string' ? body.appearanceId.trim() : ''
  const imageIndex = body?.imageIndex

  const parsedImageIndex = toNumber(imageIndex)
  if (!type || !id || parsedImageIndex === null) {
    throw new ApiError('INVALID_PARAMS')
  }

  if (type !== 'character' && type !== 'location' && type !== 'prop') {
    throw new ApiError('INVALID_PARAMS')
  }

  const taskType = type === 'character' ? TASK_TYPE.IMAGE_CHARACTER : TASK_TYPE.IMAGE_LOCATION
  const targetType = type === 'character' ? 'CharacterAppearance' : 'LocationImage'
  let targetId = type === 'character' ? (appearanceId || id) : id
  if (type === 'character') {
    if (appearanceId) {
      const appearance = await prisma.characterAppearance.findFirst({
        where: {
          id: appearanceId,
          characterId: id,
          character: {
            novelPromotionProject: {
              projectId,
            },
          },
        },
        select: { id: true },
      })
      if (!appearance) {
        throw new ApiError('NOT_FOUND')
      }
      targetId = appearance.id
      // Enforce base-before-variant rule: secondary character variants require the primary appearance image first.
      const appearanceMeta = await prisma.characterAppearance.findUnique({
        where: { id: appearance.id },
        select: { appearanceIndex: true, characterId: true },
      })
      if (appearanceMeta && appearanceMeta.appearanceIndex > PRIMARY_APPEARANCE_INDEX) {
        const primaryAppearance = await prisma.characterAppearance.findFirst({
          where: {
            characterId: appearanceMeta.characterId,
            appearanceIndex: PRIMARY_APPEARANCE_INDEX,
          },
          select: { imageUrl: true, imageUrls: true },
        })
        const primaryUrls = typeof primaryAppearance?.imageUrls === 'string' && primaryAppearance.imageUrls.trim()
          ? decodeImageUrlsFromDb(primaryAppearance.imageUrls, 'characterAppearance.imageUrls')
          : []
        const hasPrimaryImage = Boolean(
          primaryAppearance?.imageUrl?.trim()
          || primaryUrls.some((url) => typeof url === 'string' && url.trim().length > 0),
        )
        if (!hasPrimaryImage) {
          throw new ApiError('INVALID_PARAMS', {
            message: '请先生成该角色的主体形象图，再基于主图生成变体图（以保证同一角色人脸一致）。',
          })
        }
      }
    } else {
      const character = await prisma.novelPromotionCharacter.findFirst({
        where: {
          id,
          novelPromotionProject: {
            projectId,
          },
        },
        select: { id: true },
      })
      if (!character) {
        throw new ApiError('NOT_FOUND')
      }
      targetId = character.id
    }
  } else {
    const image = await prisma.locationImage.findFirst({
      where: {
        locationId: id,
        imageIndex: parsedImageIndex,
        location: {
          novelPromotionProject: {
            projectId,
          },
        },
      },
      select: { id: true },
    })
    if (!image) {
      throw new ApiError('NOT_FOUND')
    }
  }

  const hasOutputAtStart = type === 'character'
    ? await hasCharacterAppearanceOutput({
      appearanceId: appearanceId ? targetId : undefined,
      characterId: id
    })
    : await hasLocationImageOutput({
      locationId: id,
      imageIndex: parsedImageIndex
    })

  const projectModelConfig = await getProjectModelConfig(projectId, session.user.id)
  const imageModel = type === 'character'
    ? projectModelConfig.characterModel
    : projectModelConfig.locationModel
  const {
    candidateCount: _ignoredCandidateCount,
    count: _ignoredCount,
    imageModel: _ignoredImageModel,
    modelId: _ignoredModelId,
    model: _ignoredModel,
    resolution: _ignoredResolution,
    generationOptions: _ignoredGenerationOptions,
    billingInfo: _ignoredBillingInfo,
    ...safeBody
  } = body
  const basePayload = {
    ...safeBody,
    type,
    id,
    ...(appearanceId ? { appearanceId: targetId } : {}),
    imageIndex: parsedImageIndex,
    // BILL-038: Single-image regeneration strictly generates and bills 1 image
    count: 1,
  }

  let billingPayload: Record<string, unknown>
  try {
    billingPayload = await buildImageBillingPayload({
      projectId,
      userId: session.user.id,
      imageModel,
      basePayload,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Image model capability not configured'
    throw new ApiError('INVALID_PARAMS', { code: 'IMAGE_MODEL_CAPABILITY_NOT_CONFIGURED', message })
  }
  const result = await submitTask({
    userId: session.user.id,
    locale,
    requestId: getRequestId(request),
    projectId,
    type: taskType,
    targetType,
    targetId,
    payload: withTaskUiPayload(billingPayload, {
      intent: 'regenerate',
      hasOutputAtStart
    }),
    dedupeKey: `${taskType}:${targetId}:single:${imageIndex}`,
    billingInfo: buildDefaultTaskBillingInfo(taskType, billingPayload)
  })

  return NextResponse.json(result)
})
