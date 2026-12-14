import { NextRequest, NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { applyMembershipDiscount, calcImage, calcVideo, calcVoice } from '@/lib/billing/cost'
import { resolveActiveMembershipDiscountRate } from '@/lib/billing/service'
import { BillingOperationError } from '@/lib/billing/errors'
import { cnyToPoints } from '@/lib/billing/credit-policy'
import { getCapabilityOptionFields, resolveBuiltinCapabilitiesByModelKey } from '@/lib/model-capabilities/lookup'
import { CANVAS_VIDEO_SUPERRESOLVE_TARGETS, resolveCanvasSuperresolveGenerationResolution, type CanvasVideoSuperresolveTarget } from '@/lib/canvas/generator-options'
import { getPlatformServiceConfigResponse } from '@/lib/platform-services/config'
import { resolveModelKeyForViewer, viewerContextFromSession } from '@/lib/platform-services/model-selection'
import { isTeamModelKey } from '@/lib/platform-services/team-model-mappings-contract'

function text(value: unknown) {
  return typeof value === 'string' ? value.trim() : ''
}

function positiveInteger(value: unknown, fallback: number, maximum: number) {
  if (value === null || value === undefined || (typeof value === 'string' && value.trim() === '')) {
    return fallback
  }
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback
  return Math.max(1, Math.min(maximum, Math.floor(parsed)))
}

function positiveNumber(value: unknown, fallback: number, maximum: number) {
  if (value === null || value === undefined || (typeof value === 'string' && value.trim() === '')) {
    return fallback
  }
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback
  return Math.min(maximum, parsed)
}

export const GET = apiHandler(async (request: NextRequest) => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const type = text(request.nextUrl.searchParams.get('type'))
  const requestedModel = text(request.nextUrl.searchParams.get('model'))
  if ((type !== 'image' && type !== 'video' && type !== 'audio') || !requestedModel) {
    throw new ApiError('INVALID_PARAMS', { message: '生成报价类型或模型参数无效。' })
  }

  // Local non-billed media tools (e.g. local-ffmpeg) cost 0 points.
  if (requestedModel === 'local-ffmpeg') {
    return NextResponse.json({ success: true, costCny: 0, points: 0 })
  }

  // BILL-015: Authorize ALL non-local models through resolveModelKeyForViewer so raw upstream or
  // disabled keys cannot bypass retail markup, while preserving team::* retail keys for sub-accounts.
  const viewer = viewerContextFromSession(authResult.session)
  const resolved = resolveModelKeyForViewer(
    getPlatformServiceConfigResponse(),
    requestedModel,
    type,
    viewer,
  )
  if (!resolved.allowed) {
    throw new ApiError('FORBIDDEN', { message: resolved.reason || '当前模型不可用。' })
  }
  const model = isTeamModelKey(requestedModel) ? requestedModel : resolved.modelKey

  try {
    let costCny = 0
    if (type === 'image') {
      const requestedRes = text(request.nextUrl.searchParams.get('resolution'))
      const requestedQuality = text(request.nextUrl.searchParams.get('quality'))
      costCny = calcImage(model, positiveInteger(request.nextUrl.searchParams.get('count'), 1, 100), {
        ...(requestedRes ? { resolution: requestedRes } : {}),
        ...(requestedQuality ? { quality: requestedQuality } : {}),
      })
    } else if (type === 'video') {
      const containsVideoInput = request.nextUrl.searchParams.get('containsVideoInput') === 'true'
      const target = text(request.nextUrl.searchParams.get('superresolveTarget')).toLowerCase()
      const requestedRes = text(request.nextUrl.searchParams.get('resolution'))
      const fields = getCapabilityOptionFields('video', resolveBuiltinCapabilitiesByModelKey('video', model))
      let resolution = requestedRes || (typeof fields.resolution?.[0] === 'string' ? fields.resolution[0] : '720p')
      if (target) {
        if (!CANVAS_VIDEO_SUPERRESOLVE_TARGETS.includes(target as CanvasVideoSuperresolveTarget)) {
          throw new ApiError('INVALID_PARAMS', { message: '超分目标无效。' })
        }
        resolution = resolveCanvasSuperresolveGenerationResolution(target as CanvasVideoSuperresolveTarget, fields.resolution || [])
      }
      const rawGenerateAudio = request.nextUrl.searchParams.get('generateAudio')
      const generateAudio = rawGenerateAudio === null
        ? undefined
        : rawGenerateAudio !== 'false'
      const aspectRatio = text(request.nextUrl.searchParams.get('aspectRatio'))
      costCny = calcVideo(
        model,
        resolution,
        1,
        {
          resolution,
          duration: positiveInteger(request.nextUrl.searchParams.get('duration'), 5, 60),
          generationMode: text(request.nextUrl.searchParams.get('generationMode')) || 'normal',
          ...(aspectRatio ? { aspectRatio } : {}),
          ...(generateAudio !== undefined ? { generateAudio } : {}),
          ...(containsVideoInput ? {
            containsVideoInput,
            inputVideoSeconds: positiveNumber(request.nextUrl.searchParams.get('inputVideoSeconds'), 5, 3600),
          } : {}),
        },
      )
    } else {
      costCny = calcVoice(positiveNumber(request.nextUrl.searchParams.get('duration'), 15, 600), model)
    }

    const discountRate = await resolveActiveMembershipDiscountRate(authResult.session.user.id)
    const discountedCostCny = applyMembershipDiscount(costCny, discountRate)

    return NextResponse.json({
      success: true,
      costCny: discountedCostCny,
      points: cnyToPoints(discountedCostCny),
      discountRate,
    })
  } catch (error) {
    if (error instanceof BillingOperationError) {
      throw new ApiError('INVALID_PARAMS', { message: error.message, code: error.code, details: error.details })
    }
    throw error
  }
})
