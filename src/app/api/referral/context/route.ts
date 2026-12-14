import { NextRequest, NextResponse } from 'next/server'
import { apiHandler } from '@/lib/api-errors'
import { SIGNUP_TRIAL_POLICY } from '@/lib/account/hierarchy'
import { previewCodeAcrossNamespaces } from '@/lib/distribution/codes'
import { REF_COOKIE_NAME, verifyRefCookiePayload } from '@/lib/distribution/constants'

/**
 * Public helper so `/auth/signup` and `/` can read the signed `HttpOnly` `lm_ref_ctx`
 * cookie safely without exposing raw PII or letting client JS forge cookies (CC-07).
 */
export const GET = apiHandler(async (request: NextRequest) => {
  const cookieRaw = request.cookies.get(REF_COOKIE_NAME)?.value
  const payload = verifyRefCookiePayload(cookieRaw)
  if (!payload?.code) {
    return NextResponse.json(
      {
        success: true,
        valid: false,
        namespace: 'UNKNOWN',
        code: '',
        policy: SIGNUP_TRIAL_POLICY,
      },
      { headers: { 'Cache-Control': 'private, no-store, max-age=0' } },
    )
  }

  const preview = await previewCodeAcrossNamespaces(payload.code)
  return NextResponse.json(
    {
      success: true,
      ...preview,
    },
    { headers: { 'Cache-Control': 'private, no-store, max-age=0' } },
  )
})
