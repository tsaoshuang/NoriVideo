import { NextRequest, NextResponse } from 'next/server'
import { apiHandler } from '@/lib/api-errors'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import {
  getSupportGroupQrPublicView,
  readSupportGroupQrImageBuffer,
} from '@/lib/platform-services/support-group-qr'

export const GET = apiHandler(async (request: NextRequest) => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  if (request.nextUrl.searchParams.get('image') === '1') {
    const asset = await readSupportGroupQrImageBuffer({ allowDisabled: false })
    if (!asset) {
      return new NextResponse(null, {
        status: 404,
        headers: { 'Cache-Control': 'private, no-store, max-age=0' },
      })
    }
    return new NextResponse(new Uint8Array(asset.buffer), {
      status: 200,
      headers: {
        'Content-Type': asset.mimeType,
        'Content-Length': String(asset.buffer.length),
        'Content-Disposition': 'inline',
        'Cache-Control': 'private, max-age=300',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  }

  return NextResponse.json(
    {
      success: true,
      supportGroupQr: getSupportGroupQrPublicView(),
    },
    { headers: { 'Cache-Control': 'private, no-store, max-age=0', Pragma: 'no-cache' } },
  )
})
