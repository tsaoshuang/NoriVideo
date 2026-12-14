import { NextRequest, NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isErrorResponse, requireAdminAuth } from '@/lib/api-auth'
import { canAccessTeamWorkspaceManagement } from '@/lib/account/hierarchy'
import { isDirectSubaccountOf } from '@/lib/account/management'
import { isSubaccountRole, normalizeAccountRole } from '@/lib/account/permissions'
import { prisma } from '@/lib/prisma'
import {
  MAX_WORKFLOW_CONCURRENCY,
  MIN_WORKFLOW_CONCURRENCY,
  normalizeUserConcurrencyPolicy,
  type ConcurrencyPresetKey,
  type UserConcurrencyPolicy,
} from '@/lib/workflow-concurrency'

const DELETED_ACCOUNT_STATUS = 'deleted'

const PRESET_POLICIES: Readonly<Record<ConcurrencyPresetKey, UserConcurrencyPolicy>> = {
  standard_5: { analysis: 5, image: 5, video: 5, voice: 5, cap: 5 },
  unlocked_5_10: { analysis: 5, image: 5, video: 5, voice: 5, cap: 10 },
  max_10: { analysis: 10, image: 10, video: 10, voice: 10, cap: 10 },
}

const CHANNELS = ['analysis', 'image', 'video', 'voice'] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function isConcurrencyPresetKey(value: unknown): value is ConcurrencyPresetKey {
  return typeof value === 'string' && Object.hasOwn(PRESET_POLICIES, value)
}

function parseBoundedConcurrencyInt(
  value: unknown,
  field: string,
  max: number,
  label: string,
): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < MIN_WORKFLOW_CONCURRENCY || value > max) {
    throw new ApiError('INVALID_PARAMS', {
      field,
      message: `${label}必须在 ${MIN_WORKFLOW_CONCURRENCY} 至 ${max} 之间（整数）。`,
    })
  }
  return value
}

export const PATCH = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ userId: string }> },
) => {
  const authResult = await requireAdminAuth()
  if (isErrorResponse(authResult)) return authResult

  const operatorId = authResult.session.user.actorId || authResult.session.user.id
  const operatorRole = normalizeAccountRole(authResult.session.user.role)
  const { userId } = await context.params

  const target = await prisma.user.findFirst({
    where: { id: userId, status: { not: DELETED_ACCOUNT_STATUS } },
    select: {
      id: true,
      role: true,
      status: true,
      parentAccountId: true,
      workspaceOwnerId: true,
      preferences: {
        select: {
          analysisConcurrency: true,
          imageConcurrency: true,
          videoConcurrency: true,
          voiceConcurrency: true,
          concurrencyCap: true,
        },
      },
    },
  })

  if (!target) {
    throw new ApiError('NOT_FOUND', { message: '目标账号不存在。' })
  }

  const targetRole = normalizeAccountRole(target.role)
  if (targetRole === 'super_admin') {
    throw new ApiError('FORBIDDEN', { message: '不可修改平台管理员账号的并发配额。' })
  }

  if (operatorRole !== 'super_admin') {
    const allowedTeamManager =
      canAccessTeamWorkspaceManagement(authResult.session.user)
      && isSubaccountRole(targetRole)
      && isDirectSubaccountOf(target, operatorId)
    if (!allowedTeamManager) {
      throw new ApiError('FORBIDDEN', { message: '仅平台管理员或所属团队管理员可调整该账号并发配额。' })
    }
  }

  let body: Record<string, unknown>
  try {
    const parsed = await request.json()
    if (!isRecord(parsed)) throw new ApiError('INVALID_PARAMS', { field: 'body' })
    body = parsed
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError('INVALID_PARAMS', { field: 'body' })
  }

  const hasPreset = body.preset !== undefined
  const hasCap = body.cap !== undefined
  const hasAnyChannel = CHANNELS.some((channel) => body[channel] !== undefined)

  if (!hasPreset && !hasCap && !hasAnyChannel) {
    throw new ApiError('INVALID_PARAMS', { message: '请至少指定 preset、cap 或具体并发通道值。' })
  }

  if (hasPreset && !isConcurrencyPresetKey(body.preset)) {
    throw new ApiError('INVALID_PARAMS', {
      field: 'preset',
      message: 'preset 仅支持 standard_5、unlocked_5_10 或 max_10。',
    })
  }

  const basePolicy: UserConcurrencyPolicy = hasPreset
    ? PRESET_POLICIES[body.preset as ConcurrencyPresetKey]
    : normalizeUserConcurrencyPolicy(target.preferences)

  const effectiveCap = hasCap
    ? parseBoundedConcurrencyInt(body.cap, 'cap', MAX_WORKFLOW_CONCURRENCY, '并发可调上限')
    : basePolicy.cap

  const nextPolicy: UserConcurrencyPolicy = {
    cap: effectiveCap,
    analysis: basePolicy.analysis,
    image: basePolicy.image,
    video: basePolicy.video,
    voice: basePolicy.voice,
  }

  const channelLabels: Record<typeof CHANNELS[number], string> = {
    analysis: '分析并发上限',
    image: '图像并发上限',
    video: '视频并发上限',
    voice: '语音并发上限',
  }

  for (const channel of CHANNELS) {
    if (body[channel] !== undefined) {
      nextPolicy[channel] = parseBoundedConcurrencyInt(
        body[channel],
        channel,
        effectiveCap,
        channelLabels[channel],
      )
    } else {
      nextPolicy[channel] = Math.min(basePolicy[channel], effectiveCap)
    }
  }

  const prefData = {
    concurrencyCap: nextPolicy.cap,
    analysisConcurrency: nextPolicy.analysis,
    imageConcurrency: nextPolicy.image,
    videoConcurrency: nextPolicy.video,
    voiceConcurrency: nextPolicy.voice,
  }

  const updatedPref = await prisma.userPreference.upsert({
    where: { userId: target.id },
    update: prefData,
    create: {
      userId: target.id,
      ...prefData,
    },
    select: {
      analysisConcurrency: true,
      imageConcurrency: true,
      videoConcurrency: true,
      voiceConcurrency: true,
      concurrencyCap: true,
    },
  })

  return NextResponse.json({
    success: true,
    userId: target.id,
    concurrency: normalizeUserConcurrencyPolicy(updatedPref),
  })
})
