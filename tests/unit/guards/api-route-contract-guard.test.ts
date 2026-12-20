import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  API_HANDLER_ALLOWLIST,
  PUBLIC_ROUTE_ALLOWLIST,
  inspectRouteContract,
} from '../../../scripts/guards/api-route-contract-guard.mjs'

describe('api route contract guard', () => {
  it('requires the personal account and recovery checks in their own handlers', () => {
    const path = 'src/app/api/auth/personal-password/route.ts'
    const code = readFileSync(path, 'utf8')
    expect(inspectRouteContract(path, code)).toEqual([])
    for (const check of ['getAuthSession', 'currentAccount', 'checkRateLimit', 'consumeSmsCaptchaTicket', 'verifyAndConsumeSmsCode']) {
      expect(inspectRouteContract(path, code.replace(`await ${check}(`, `await other(`)), check).not.toEqual([])
    }
    expect(inspectRouteContract(path, code + '\nexport const PATCH = POST')).not.toEqual([])
  })

  it('permits only the dedicated GET status route', () => {
    const path = 'src/app/api/system/availability/route.ts'
    const code = readFileSync(path, 'utf8')
    expect(inspectRouteContract(path, code)).toEqual([])
    expect(inspectRouteContract(path, code.replace('await availability()', 'null'))).not.toEqual([])
    expect(inspectRouteContract(path, code + '\nexport { GET as POST }')).not.toEqual([])
    expect(inspectRouteContract('src/app/api/system/private/route.ts', code)).not.toEqual([])
  })

  it('allows explicit public and framework-managed exceptions', () => {
    expect(API_HANDLER_ALLOWLIST.has('src/app/api/auth/[...nextauth]/route.ts')).toBe(true)
    expect(PUBLIC_ROUTE_ALLOWLIST.has('src/app/api/system/boot-id/route.ts')).toBe(false)
    expect(
      inspectRouteContract(
        'src/app/api/system/boot-id/route.ts',
        'export async function GET() { return Response.json({ bootId: "x" }) }',
      ),
    ).toEqual([
      'src/app/api/system/boot-id/route.ts missing apiHandler wrapper',
      'src/app/api/system/boot-id/route.ts missing requireUserAuth/requireUserPermission/requireProjectAuth/requireProjectAuthLight',
    ])
  })

  it('passes protected routes that use apiHandler and explicit auth', () => {
    const content = `
      import { requireUserAuth } from '@/lib/api-auth'
      import { apiHandler } from '@/lib/api-errors'
      export const GET = apiHandler(async () => {
        await requireUserAuth()
        return Response.json({ ok: true })
      })
    `

    expect(inspectRouteContract('src/app/api/user/secure/route.ts', content)).toEqual([])

    const adminContent = `
      import { requireAdminAuth } from '@/lib/api-auth'
      import { apiHandler } from '@/lib/api-errors'
      export const GET = apiHandler(async () => {
        await requireAdminAuth()
        return Response.json({ ok: true })
      })
    `
    expect(inspectRouteContract('src/app/api/admin/accounts/route.ts', adminContent)).toEqual([])

    const superAdminContent = `
      import { requireSuperAdminAuth } from '@/lib/api-auth'
      import { apiHandler } from '@/lib/api-errors'
      export const GET = apiHandler(async () => {
        await requireSuperAdminAuth()
        return Response.json({ ok: true })
      })
    `
    expect(inspectRouteContract('src/app/api/admin/services/route.ts', superAdminContent)).toEqual([])

    const permissionContent = `
      import { requireUserPermission } from '@/lib/api-auth'
      import { apiHandler } from '@/lib/api-errors'
      export const PATCH = apiHandler(async () => {
        await requireUserPermission(['assetWrite'])
        return Response.json({ ok: true })
      })
    `
    expect(inspectRouteContract('src/app/api/frameos/materials/[materialId]/route.ts', permissionContent)).toEqual([])
  })

  it('recognizes the authenticated collaboration assignment route delegate', () => {
    const content = `
      import { apiHandler } from '@/lib/api-errors'
      import { handleAssignmentGet } from '@/lib/collaboration/assignment-http'
      export const GET = apiHandler((request) => handleAssignmentGet(request, 'my'))
    `

    expect(inspectRouteContract('src/app/api/collaboration/assignments/my/route.ts', content)).toEqual([])
  })

  it('requires the Douyin consumer auth and app binding in every protected handler', () => {
    const imports = `
      import { requireDyUser, assertUserApp, dyAppIdOf } from '@/lib/mp/dy/auth'
      import { apiHandler } from '@/lib/api-errors'
    `
    const guarded = (method: string) => `
      export const ${method} = apiHandler(async (request) => {
        const appId = dyAppIdOf(request)
        const auth = await requireDyUser(request)
        assertUserApp(auth.user, appId)
        return Response.json({ ok: true })
      })
    `
    const route = 'src/app/api/mp/dy/save/route.ts'
    expect(inspectRouteContract(route, imports + guarded('GET') + guarded('PUT'))).toEqual([])
    expect(inspectRouteContract(route, imports + guarded('GET') + `
      export const PUT = apiHandler(async (request) => {
        // await requireDyUser(request)
        // assertUserApp(auth.user, appId)
        return Response.json({ ok: true })
      })
    `)).toHaveLength(1)
    expect(inspectRouteContract(
      'src/app/api/admin/save/route.ts', imports + guarded('GET') + guarded('PUT'),
    )).toHaveLength(1)
  })

  it('allows initial password authentication only on the dedicated change-password route', () => {
    const content = `
      import { getAuthSession } from '@/lib/api-auth'
      import { apiHandler } from '@/lib/api-errors'
      export const POST = apiHandler(async () => {
        const session = await getAuthSession()
        return Response.json({ authenticated: Boolean(session) })
      })
    `
    expect(inspectRouteContract('src/app/api/auth/change-password/route.ts', content)).toEqual([])
    expect(inspectRouteContract('src/app/api/user/secure/route.ts', content)).toEqual([
      'src/app/api/user/secure/route.ts missing requireUserAuth/requireUserPermission/requireProjectAuth/requireProjectAuthLight',
    ])
    expect(inspectRouteContract('src/app/api/auth/change-password/route.ts', 'export const POST = apiHandler(async () => Response.json({ ok: true }))')).toEqual([
      'src/app/api/auth/change-password/route.ts missing requireUserAuth/requireUserPermission/requireProjectAuth/requireProjectAuthLight',
    ])
  })

  it('flags protected routes that skip apiHandler or auth', () => {
    const missingApiHandler = `
      import { requireUserAuth } from '@/lib/api-auth'
      export async function GET() {
        await requireUserAuth()
        return Response.json({ ok: true })
      }
    `
    const missingAuth = `
      import { apiHandler } from '@/lib/api-errors'
      export const GET = apiHandler(async () => Response.json({ ok: true }))
    `

    expect(inspectRouteContract('src/app/api/user/secure/route.ts', missingApiHandler)).toEqual([
      'src/app/api/user/secure/route.ts missing apiHandler wrapper',
    ])
    expect(inspectRouteContract('src/app/api/user/secure/route.ts', missingAuth)).toEqual([
      'src/app/api/user/secure/route.ts missing requireUserAuth/requireUserPermission/requireProjectAuth/requireProjectAuthLight',
    ])
  })
})
