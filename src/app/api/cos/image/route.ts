import { NextRequest, NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { assertAuthorizedStorageKeyForSession } from '@/lib/storage/access-guard'

export const GET = apiHandler(async (request: NextRequest) => {
  const auth = await requireUserAuth()
  if (isErrorResponse(auth)) return auth

  const { searchParams } = new URL(request.url)
  const rawKey = searchParams.get('key')
  const expires = searchParams.get('expires') || '3600'

  if (!rawKey) {
    throw new ApiError('INVALID_PARAMS')
  }
  const key = await assertAuthorizedStorageKeyForSession(rawKey, auth.session)

  const location = `/api/storage/sign?key=${encodeURIComponent(key)}&expires=${encodeURIComponent(expires)}`
  return NextResponse.redirect(new URL(location, request.url))
})
