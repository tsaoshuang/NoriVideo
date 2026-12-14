import { NextResponse } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PERSONAL_USERNAME_MAX_LENGTH,
  PERSONAL_USERNAME_MIN_LENGTH,
  isChinesePhoneLike,
  validatePersonalUsername,
} from '@/lib/auth/personal-username'
import { buildMockRequest } from '../../../helpers/request'

interface MockUserRow {
  id: string
  name: string
  role: string
  roleLabel: string | null
  accountLayer: string
  billingOrigin: string
  parentAccountId: string | null
  phoneHash: string | null
  phoneMasked: string | null
  status: string
  workspaceTeamProfile: { mode: string } | null
}

const state = vi.hoisted(() => ({
  authenticated: true,
  sessionUser: {
    id: 'user-personal-1',
    actorId: 'user-personal-1',
    role: 'personal',
    accountLayer: 'personal_user',
    billingOrigin: 'self_serve',
    parentAccountId: null as string | null,
    phoneMasked: '138****8000' as string | null,
    workspaceMode: 'personal' as 'personal' | 'team',
  } as Record<string, unknown>,
  users: new Map<string, MockUserRow>(),
  rateLimitResult: {
    limited: false,
    remaining: 9,
    retryAfterSeconds: 0,
  },
  forceNextUpdateP2002: false,
}))

const requireUserAuthMock = vi.hoisted(() =>
  vi.fn(async () => {
    if (!state.authenticated) {
      return NextResponse.json(
        {
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Unauthorized' },
        },
        { status: 401 },
      )
    }
    return {
      session: {
        user: state.sessionUser,
      },
    }
  }),
)

const checkRateLimitMock = vi.hoisted(() =>
  vi.fn(async () => ({ ...state.rateLimitResult })),
)

const prismaMock = vi.hoisted(() => ({
  user: {
    findUnique: vi.fn(async ({ where }: { where: { id?: string; name?: string } }) => {
      if (where.id) {
        return state.users.get(where.id) ?? null
      }
      if (where.name) {
        for (const user of state.users.values()) {
          if (user.name === where.name) {
            return { id: user.id }
          }
        }
      }
      return null
    }),
    update: vi.fn(async ({ where, data }: { where: { id: string }; data: { name: string } }) => {
      if (state.forceNextUpdateP2002) {
        state.forceNextUpdateP2002 = false
        throw Object.assign(new Error('Unique constraint failed on the constraint: `User_name_key`'), {
          code: 'P2002',
        })
      }
      for (const user of state.users.values()) {
        if (user.id !== where.id && user.name === data.name) {
          throw Object.assign(new Error('Unique constraint failed on the constraint: `User_name_key`'), {
            code: 'P2002',
          })
        }
      }
      const target = state.users.get(where.id)
      if (!target) {
        throw Object.assign(new Error('Record to update not found.'), { code: 'P2025' })
      }
      target.name = data.name
      return { id: target.id, name: target.name }
    }),
  },
}))

vi.mock('@/lib/api-auth', () => ({
  isErrorResponse: (value: unknown) => value instanceof Response,
  requireUserAuth: requireUserAuthMock,
}))

vi.mock('@/lib/prisma', () => ({
  prisma: prismaMock,
}))

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: checkRateLimitMock,
}))

async function callProfileGet() {
  const { GET } = await import('@/app/api/user/profile/route')
  const req = buildMockRequest({
    path: '/api/user/profile',
    method: 'GET',
  })
  return await GET(req, { params: Promise.resolve({}) })
}

async function callProfilePatch(body: unknown) {
  const { PATCH } = await import('@/app/api/user/profile/route')
  const req = buildMockRequest({
    path: '/api/user/profile',
    method: 'PATCH',
    body,
  })
  return await PATCH(req, { params: Promise.resolve({}) })
}

describe('personal-username validation helper & /api/user/profile contract', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.authenticated = true
    state.forceNextUpdateP2002 = false
    state.rateLimitResult = {
      limited: false,
      remaining: 9,
      retryAfterSeconds: 0,
    }
    state.users.clear()

    state.users.set('user-personal-1', {
      id: 'user-personal-1',
      name: '创作者_AB12',
      role: 'personal',
      roleLabel: '个人创作者',
      accountLayer: 'personal_user',
      billingOrigin: 'self_serve',
      parentAccountId: null,
      phoneHash: 'hash_p1',
      phoneMasked: '138****8000',
      status: 'active',
      workspaceTeamProfile: { mode: 'personal' },
    })

    state.users.set('user-studio-1', {
      id: 'user-studio-1',
      name: '创作者_ST99',
      role: 'personal',
      roleLabel: '个人创作者',
      accountLayer: 'personal_user',
      billingOrigin: 'self_serve',
      parentAccountId: null,
      phoneHash: 'hash_s1',
      phoneMasked: '139****9000',
      status: 'active',
      workspaceTeamProfile: { mode: 'team' },
    })

    state.users.set('user-other-1', {
      id: 'user-other-1',
      name: '已占用用户名',
      role: 'personal',
      roleLabel: '个人创作者',
      accountLayer: 'personal_user',
      billingOrigin: 'self_serve',
      parentAccountId: null,
      phoneHash: 'hash_o1',
      phoneMasked: '137****7000',
      status: 'active',
      workspaceTeamProfile: { mode: 'personal' },
    })

    state.users.set('user-writer-1', {
      id: 'user-writer-1',
      name: '子账号编剧',
      role: 'writer',
      roleLabel: '创作成员',
      accountLayer: 'team_member',
      billingOrigin: 'b2b_managed',
      parentAccountId: 'user-admin-1',
      phoneHash: null,
      phoneMasked: null,
      status: 'active',
      workspaceTeamProfile: null,
    })

    state.users.set('user-storyboard-1', {
      id: 'user-storyboard-1',
      name: '子账号分镜',
      role: 'storyboard',
      roleLabel: '创作成员',
      accountLayer: 'team_member',
      billingOrigin: 'b2b_managed',
      parentAccountId: 'user-admin-1',
      phoneHash: null,
      phoneMasked: null,
      status: 'active',
      workspaceTeamProfile: null,
    })

    state.users.set('user-admin-1', {
      id: 'user-admin-1',
      name: '企业主账号',
      role: 'admin',
      roleLabel: '管理账号',
      accountLayer: 'team_admin',
      billingOrigin: 'b2b_managed',
      parentAccountId: 'user-super-1',
      phoneHash: null,
      phoneMasked: null,
      status: 'active',
      workspaceTeamProfile: { mode: 'team' },
    })

    state.users.set('user-super-1', {
      id: 'user-super-1',
      name: '平台管理员',
      role: 'super_admin',
      roleLabel: '平台 Admin',
      accountLayer: 'platform_admin',
      billingOrigin: 'platform',
      parentAccountId: null,
      phoneHash: null,
      phoneMasked: null,
      status: 'active',
      workspaceTeamProfile: null,
    })

    state.sessionUser = {
      id: 'user-personal-1',
      actorId: 'user-personal-1',
      role: 'personal',
      accountLayer: 'personal_user',
      billingOrigin: 'self_serve',
      parentAccountId: null,
      phoneMasked: '138****8000',
      workspaceMode: 'personal',
    }
  })

  it('validates personal username boundaries and rejects phone-like / reserved / control formats', () => {
    expect(PERSONAL_USERNAME_MIN_LENGTH).toBe(2)
    expect(PERSONAL_USERNAME_MAX_LENGTH).toBe(64)
    expect(isChinesePhoneLike('13800138000')).toBe(true)
    expect(isChinesePhoneLike('+86 138-0013-8000')).toBe(true)
    expect(isChinesePhoneLike('008613800138000')).toBe(true)
    expect(isChinesePhoneLike('Alice_01')).toBe(false)

    expect(validatePersonalUsername('  星辰导演  ')).toEqual({ ok: true, username: '星辰导演' })
    expect(validatePersonalUsername('a'.repeat(64))).toEqual({ ok: true, username: 'a'.repeat(64) })
    expect(validatePersonalUsername('a').ok).toBe(false)
    expect(validatePersonalUsername('a'.repeat(65)).ok).toBe(false)
    expect(validatePersonalUsername('<script>').ok).toBe(false)
    expect(validatePersonalUsername('deleted-abc').ok).toBe(false)
    expect(validatePersonalUsername('13800138000').ok).toBe(false)
    expect(validatePersonalUsername('ab\ncd').ok).toBe(false)
  })

  it('rejects unauthenticated GET and PATCH requests with 401', async () => {
    state.authenticated = false

    const getRes = await callProfileGet()
    expect(getRes.status).toBe(401)

    const patchRes = await callProfilePatch({ username: '新昵称' })
    expect(patchRes.status).toBe(401)
    expect(prismaMock.user.update).not.toHaveBeenCalled()
  })

  it('allows C-end personal_user to inspect profile and rename username cleanly', async () => {
    const getRes = await callProfileGet()
    expect(getRes.status).toBe(200)
    expect(getRes.headers.get('cache-control')).toBe('private, no-store, max-age=0')
    const getPayload = await getRes.json() as {
      success: boolean
      profile: {
        id: string
        username: string
        canEditUsername: boolean
        roleLabel: string | null
        phoneMasked: string | null
      }
    }
    expect(getPayload).toEqual({
      success: true,
      profile: {
        id: 'user-personal-1',
        username: '创作者_AB12',
        canEditUsername: true,
        roleLabel: '个人创作者',
        phoneMasked: '138****8000',
      },
    })

    const patchRes = await callProfilePatch({ username: '  新锐导演A  ' })
    expect(patchRes.status).toBe(200)
    expect(patchRes.headers.get('cache-control')).toBe('private, no-store, max-age=0')
    const patchPayload = await patchRes.json() as {
      success: boolean
      username: string
      unchanged: boolean
    }
    expect(patchPayload).toEqual({
      success: true,
      username: '新锐导演A',
      unchanged: false,
    })

    expect(checkRateLimitMock).toHaveBeenCalledWith(
      'user:profile:username',
      'user-personal-1',
      { windowSeconds: 60, maxRequests: 10 },
    )
    expect(prismaMock.user.update).toHaveBeenCalledWith({
      where: { id: 'user-personal-1' },
      data: { name: '新锐导演A' },
      select: { id: true, name: true },
    })
  })

  it('allows C-end Studio-upgraded personal user (workspaceMode: team) to rename username', async () => {
    state.sessionUser = {
      id: 'user-studio-1',
      actorId: 'user-studio-1',
      role: 'personal',
      accountLayer: 'personal_user',
      billingOrigin: 'self_serve',
      parentAccountId: null,
      phoneMasked: '139****9000',
      workspaceMode: 'team',
    }

    const getRes = await callProfileGet()
    expect(getRes.status).toBe(200)
    const getPayload = await getRes.json() as { profile: { canEditUsername: boolean } }
    expect(getPayload.profile.canEditUsername).toBe(true)

    const patchRes = await callProfilePatch({ username: '工作室主理人' })
    expect(patchRes.status).toBe(200)
    const patchPayload = await patchRes.json() as { success: boolean; username: string; unchanged: boolean }
    expect(patchPayload).toEqual({
      success: true,
      username: '工作室主理人',
      unchanged: false,
    })
    expect(prismaMock.user.update).toHaveBeenCalledWith({
      where: { id: 'user-studio-1' },
      data: { name: '工作室主理人' },
      select: { id: true, name: true },
    })
  })

  it('returns 200 unchanged: true on same-name PATCH without DB update or rate-limit burn', async () => {
    const patchRes = await callProfilePatch({ username: '  创作者_AB12  ' })
    expect(patchRes.status).toBe(200)
    const payload = await patchRes.json() as { success: boolean; username: string; unchanged: boolean }
    expect(payload).toEqual({
      success: true,
      username: '创作者_AB12',
      unchanged: true,
    })
    expect(checkRateLimitMock).not.toHaveBeenCalled()
    expect(prismaMock.user.update).not.toHaveBeenCalled()
  })

  it('returns 409 CONFLICT (USERNAME_TAKEN) on pre-check conflict and concurrent P2002 race', async () => {
    const preCheckRes = await callProfilePatch({ username: '已占用用户名' })
    expect(preCheckRes.status).toBe(409)
    const preCheckPayload = await preCheckRes.json() as {
      success: boolean
      code: string
      message: string
      error: { code: string; details: { code: string } }
    }
    expect(preCheckPayload.success).toBe(false)
    expect(preCheckPayload.error.code).toBe('CONFLICT')
    expect(preCheckPayload.code).toBe('USERNAME_TAKEN')
    expect(preCheckPayload.error.details.code).toBe('USERNAME_TAKEN')
    expect(preCheckPayload.message).toContain('已被占用')
    expect(prismaMock.user.update).not.toHaveBeenCalled()

    state.forceNextUpdateP2002 = true
    const raceRes = await callProfilePatch({ username: '并发抢注名' })
    expect(raceRes.status).toBe(409)
    const racePayload = await raceRes.json() as {
      success: boolean
      code: string
      error: { code: string; details: { code: string } }
    }
    expect(racePayload.success).toBe(false)
    expect(racePayload.error.code).toBe('CONFLICT')
    expect(racePayload.code).toBe('USERNAME_TAKEN')
    expect(racePayload.error.details.code).toBe('USERNAME_TAKEN')
    expect(prismaMock.user.update).toHaveBeenCalledWith({
      where: { id: 'user-personal-1' },
      data: { name: '并发抢注名' },
      select: { id: true, name: true },
    })
  })

  it('returns 400 INVALID_PARAMS for invalid username inputs', async () => {
    const invalidInputs = [
      'a',
      'a'.repeat(65),
      '<script>',
      'deleted-test',
      '13800138000',
      '+86 138-0013-8000',
      '   ',
      'line1\nline2',
    ]

    for (const username of invalidInputs) {
      const res = await callProfilePatch({ username })
      expect(res.status, `input "${username}" should return 400`).toBe(400)
      const payload = await res.json() as {
        success: boolean
        code: string
        field: string
        error: { code: string; details: { code: string; field: string } }
      }
      expect(payload.success).toBe(false)
      expect(payload.error.code).toBe('INVALID_PARAMS')
      expect(payload.code).toBe('INVALID_USERNAME')
      expect(payload.field).toBe('username')
    }

    expect(prismaMock.user.update).not.toHaveBeenCalled()
  })

  it('blocks B2B subaccounts (writer/storyboard), B2B team_admin, super_admin, and stale personal tokens with 403 FORBIDDEN', async () => {
    const disallowedCases: Array<{
      label: string
      sessionUser: Record<string, unknown>
      expectedActorId: string
    }> = [
      {
        label: 'B2B writer subaccount',
        expectedActorId: 'user-writer-1',
        sessionUser: {
          id: 'user-admin-1',
          actorId: 'user-writer-1',
          workspaceOwnerId: 'user-admin-1',
          role: 'writer',
          accountLayer: 'team_member',
          billingOrigin: 'b2b_managed',
          parentAccountId: 'user-admin-1',
          workspaceMode: 'team',
        },
      },
      {
        label: 'B2B storyboard subaccount',
        expectedActorId: 'user-storyboard-1',
        sessionUser: {
          id: 'user-admin-1',
          actorId: 'user-storyboard-1',
          workspaceOwnerId: 'user-admin-1',
          role: 'storyboard',
          accountLayer: 'team_member',
          billingOrigin: 'b2b_managed',
          parentAccountId: 'user-admin-1',
          workspaceMode: 'team',
        },
      },
      {
        label: 'B2B team_admin',
        expectedActorId: 'user-admin-1',
        sessionUser: {
          id: 'user-admin-1',
          actorId: 'user-admin-1',
          role: 'admin',
          accountLayer: 'team_admin',
          billingOrigin: 'b2b_managed',
          parentAccountId: 'user-super-1',
          workspaceMode: 'team',
        },
      },
      {
        label: 'super_admin',
        expectedActorId: 'user-super-1',
        sessionUser: {
          id: 'user-super-1',
          actorId: 'user-super-1',
          role: 'super_admin',
          accountLayer: 'platform_admin',
          billingOrigin: 'platform',
          parentAccountId: null,
          workspaceMode: 'team',
        },
      },
      {
        label: 'stale personal token pointing to DB team_admin',
        expectedActorId: 'user-admin-1',
        sessionUser: {
          id: 'user-admin-1',
          actorId: 'user-admin-1',
          role: 'personal',
          accountLayer: 'personal_user',
          billingOrigin: 'self_serve',
          workspaceMode: 'personal',
        },
      },
    ]

    for (const item of disallowedCases) {
      state.sessionUser = item.sessionUser

      const getRes = await callProfileGet()
      expect(getRes.status, `${item.label} GET`).toBe(200)
      const getPayload = await getRes.json() as {
        profile: { id: string; canEditUsername: boolean }
      }
      expect(getPayload.profile.id, `${item.label} GET actor id`).toBe(item.expectedActorId)
      expect(getPayload.profile.canEditUsername, `${item.label} canEditUsername`).toBe(false)

      const patchRes = await callProfilePatch({ username: '越权改名测试' })
      expect(patchRes.status, `${item.label} PATCH`).toBe(403)
      const patchPayload = await patchRes.json() as {
        success: boolean
        message: string
        error: { code: string }
      }
      expect(patchPayload.success).toBe(false)
      expect(patchPayload.error.code).toBe('FORBIDDEN')
      expect(patchPayload.message).toContain('仅个人版用户支持自主修改用户名')
    }

    expect(prismaMock.user.update).not.toHaveBeenCalled()
  })

  it('returns 404 NOT_FOUND when user row is missing or deleted', async () => {
    const existing = state.users.get('user-personal-1')!
    existing.status = 'deleted'

    const getRes = await callProfileGet()
    expect(getRes.status).toBe(404)

    const patchRes = await callProfilePatch({ username: '已注销账号' })
    expect(patchRes.status).toBe(404)
    expect(prismaMock.user.update).not.toHaveBeenCalled()
  })

  it('triggers 429 RATE_LIMIT when username update rate limit is exceeded', async () => {
    state.rateLimitResult = {
      limited: true,
      remaining: 0,
      retryAfterSeconds: 42,
    }

    const res = await callProfilePatch({ username: '限流测试名' })
    expect(res.status).toBe(429)
    const payload = await res.json() as {
      success: boolean
      message: string
      retryAfterSeconds: number
      error: { code: string }
    }
    expect(payload.success).toBe(false)
    expect(payload.error.code).toBe('RATE_LIMIT')
    expect(payload.retryAfterSeconds).toBe(42)
    expect(payload.message).toBe('修改过于频繁，请在 42 秒后重试。')
    expect(checkRateLimitMock).toHaveBeenCalledWith(
      'user:profile:username',
      'user-personal-1',
      { windowSeconds: 60, maxRequests: 10 },
    )
    expect(prismaMock.user.update).not.toHaveBeenCalled()
  })
})
