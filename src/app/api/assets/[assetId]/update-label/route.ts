import { NextRequest, NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isErrorResponse, requireProjectAuth, requireUserAuth } from '@/lib/api-auth'
import { updateAssetRenderLabel } from '@/lib/assets/services/asset-label'
import type { AssetKind, AssetScope } from '@/lib/assets/contracts'

type UpdateLabelBody = {
  scope?: AssetScope
  kind?: AssetKind
  projectId?: string
  newName?: string
}

function isUpdatableKind(value: AssetKind | undefined): value is Extract<AssetKind, 'character' | 'location' | 'prop'> {
  return value === 'character' || value === 'location' || value === 'prop'
}

export const POST = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ assetId: string }> },
) => {
  const { assetId } = await context.params
  const body = await request.json() as UpdateLabelBody

  if (!body.scope || !body.newName || !isUpdatableKind(body.kind)) {
    throw new ApiError('INVALID_PARAMS')
  }

  // ADM-036: Enforce strict scope allowlist so arbitrary scope strings cannot bypass requireProjectAuth.
  if (body.scope === 'global') {
    const authResult = await requireUserAuth()
    if (isErrorResponse(authResult)) return authResult
    throw new ApiError('INVALID_PARAMS', {
      code: 'GLOBAL_ASSET_LABEL_UPDATES_DISABLED',
      message: 'Global asset images no longer support label updates',
    })
  }
  if (body.scope !== 'project' || !body.projectId) {
    throw new ApiError('INVALID_PARAMS', { details: 'scope=project and projectId are required' })
  }
  const authResult = await requireProjectAuth(body.projectId)
  if (isErrorResponse(authResult)) return authResult

  await updateAssetRenderLabel({
    scope: 'project',
    kind: body.kind,
    assetId,
    projectId: body.projectId,
    userId: authResult.session.user.id,
    newName: body.newName,
  })

  return NextResponse.json({ success: true })
})
