import { NextRequest, NextResponse } from 'next/server'
import { isPersonalUserAccount } from '@/lib/account/hierarchy'
import { isSubaccountRole, normalizeAccountRole } from '@/lib/account/permissions'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { ApiError, apiHandler } from '@/lib/api-errors'
import { validatePersonalUsername } from '@/lib/auth/personal-username'
import { prisma } from '@/lib/prisma'
import { getPrismaErrorCode } from '@/lib/prisma-error'
import { checkRateLimit } from '@/lib/rate-limit'

const PRIVATE_NO_STORE_HEADERS = {
  'Cache-Control': 'private, no-store, max-age=0',
} as const

const USERNAME_RATE_LIMIT = {
  windowSeconds: 60,
  maxRequests: 10,
} as const

const PROFILE_USER_SELECT = {
  id: true,
  name: true,
  role: true,
  roleLabel: true,
  accountLayer: true,
  billingOrigin: true,
  parentAccountId: true,
  phoneHash: true,
  phoneMasked: true,
  status: true,
  workspaceTeamProfile: {
    select: {
      mode: true,
    },
  },
} as const

function isEligiblePersonalAccount(
  user: {
    role?: unknown
    accountLayer?: unknown
    billingOrigin?: unknown
    parentAccountId?: string | null
    phoneHash?: string | null
    phoneMasked?: string | null
    workspaceMode?: string | null
  } | null | undefined,
  options?: { allowPhoneHashFallback?: boolean },
): boolean {
  if (!user) return false
  const normalizedRole = user.role ? normalizeAccountRole(user.role) : undefined
  if (normalizedRole === 'super_admin' || isSubaccountRole(normalizedRole)) {
    return false
  }
  const personalByHierarchy = isPersonalUserAccount({
    role: normalizedRole ?? user.role,
    accountLayer: user.accountLayer,
    billingOrigin: user.billingOrigin,
    parentAccountId: user.parentAccountId,
    phoneMasked: user.phoneMasked,
    workspaceMode: user.workspaceMode ?? null,
  })
  if (personalByHierarchy) return true
  return Boolean(options?.allowPhoneHashFallback && user.phoneHash)
}

export const GET = apiHandler(async () => {
  const auth = await requireUserAuth()
  if (isErrorResponse(auth)) return auth

  const actorUserId = auth.session.user.actorId || auth.session.user.id
  if (!actorUserId) {
    throw new ApiError('UNAUTHORIZED')
  }

  const user = await prisma.user.findUnique({
    where: { id: actorUserId },
    select: PROFILE_USER_SELECT,
  })
  if (!user || user.status === 'deleted') {
    throw new ApiError('NOT_FOUND', { message: '用户不存在或已注销。' })
  }

  const canEditUsername = isEligiblePersonalAccount(
    {
      role: user.role,
      accountLayer: user.accountLayer,
      billingOrigin: user.billingOrigin,
      parentAccountId: user.parentAccountId,
      phoneHash: user.phoneHash,
      phoneMasked: user.phoneMasked,
      workspaceMode: user.workspaceTeamProfile?.mode ?? null,
    },
    { allowPhoneHashFallback: true },
  )

  return NextResponse.json(
    {
      success: true,
      profile: {
        id: user.id,
        username: user.name,
        canEditUsername,
        roleLabel: user.roleLabel || null,
        phoneMasked: user.phoneMasked || null,
      },
    },
    { headers: PRIVATE_NO_STORE_HEADERS },
  )
})

export const PATCH = apiHandler(async (request: NextRequest) => {
  const auth = await requireUserAuth()
  if (isErrorResponse(auth)) return auth

  const actorUserId = auth.session.user.actorId || auth.session.user.id
  if (!actorUserId) {
    throw new ApiError('UNAUTHORIZED')
  }

  if (!isEligiblePersonalAccount(auth.session.user)) {
    throw new ApiError('FORBIDDEN', { message: '仅个人版用户支持自主修改用户名。' })
  }

  let rawBody: unknown
  try {
    rawBody = await request.json()
  } catch {
    throw new ApiError('INVALID_PARAMS', {
      field: 'username',
      code: 'INVALID_USERNAME',
      message: '请求体必须为有效的 JSON 对象。',
    })
  }
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    throw new ApiError('INVALID_PARAMS', {
      field: 'username',
      code: 'INVALID_USERNAME',
      message: '请求体必须为有效的 JSON 对象。',
    })
  }

  const body = rawBody as Record<string, unknown>
  const validated = validatePersonalUsername(body.username ?? body.name)
  if (!validated.ok) {
    throw new ApiError('INVALID_PARAMS', {
      field: 'username',
      code: validated.code,
      message: validated.message,
    })
  }

  const current = await prisma.user.findUnique({
    where: { id: actorUserId },
    select: PROFILE_USER_SELECT,
  })
  if (!current || current.status === 'deleted') {
    throw new ApiError('NOT_FOUND', { message: '用户不存在或已注销。' })
  }
  if (current.status === 'disabled') {
    throw new ApiError('FORBIDDEN', { message: '账号已停用，请联系管理员。' })
  }
  if (
    !isEligiblePersonalAccount(
      {
        role: current.role,
        accountLayer: current.accountLayer,
        billingOrigin: current.billingOrigin,
        parentAccountId: current.parentAccountId,
        phoneHash: current.phoneHash,
        phoneMasked: current.phoneMasked,
        workspaceMode: current.workspaceTeamProfile?.mode ?? null,
      },
      { allowPhoneHashFallback: true },
    )
  ) {
    throw new ApiError('FORBIDDEN', { message: '仅个人版用户支持自主修改用户名。' })
  }

  if (validated.username === current.name) {
    return NextResponse.json(
      {
        success: true,
        username: current.name,
        unchanged: true,
      },
      { headers: PRIVATE_NO_STORE_HEADERS },
    )
  }

  const rate = await checkRateLimit('user:profile:username', actorUserId, USERNAME_RATE_LIMIT)
  if (rate.limited) {
    const retryAfterSeconds = rate.retryAfterSeconds > 0 ? rate.retryAfterSeconds : 1
    throw new ApiError('RATE_LIMIT', {
      retryAfterSeconds,
      message: `修改过于频繁，请在 ${retryAfterSeconds} 秒后重试。`,
    })
  }

  const conflict = await prisma.user.findUnique({
    where: { name: validated.username },
    select: { id: true },
  })
  if (conflict && conflict.id !== actorUserId) {
    throw new ApiError('CONFLICT', {
      code: 'USERNAME_TAKEN',
      message: '该用户名已被占用，请更换其他名称。',
    })
  }

  try {
    const updated = await prisma.user.update({
      where: { id: actorUserId },
      data: { name: validated.username },
      select: { id: true, name: true },
    })
    return NextResponse.json(
      {
        success: true,
        username: updated.name,
        unchanged: false,
      },
      { headers: PRIVATE_NO_STORE_HEADERS },
    )
  } catch (error) {
    if (getPrismaErrorCode(error) === 'P2002') {
      throw new ApiError('CONFLICT', {
        code: 'USERNAME_TAKEN',
        message: '该用户名已被占用，请更换其他名称。',
      })
    }
    throw error
  }
})
