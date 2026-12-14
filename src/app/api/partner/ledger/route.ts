import { NextRequest, NextResponse } from 'next/server'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { apiHandler } from '@/lib/api-errors'
import { toMoneyNumber } from '@/lib/billing/money'
import { roundCny4 } from '@/lib/distribution/constants'
import { requireDealerPortalAuth } from '@/lib/distribution/portal-auth'
import { prisma } from '@/lib/prisma'

function decodeCursor(raw: string | null): { date: Date; id: string } | null {
  if (!raw) return null
  try {
    const decoded = Buffer.from(raw, 'base64url').toString('utf8')
    const idx = decoded.lastIndexOf('|')
    if (idx <= 0) return null
    const date = new Date(decoded.slice(0, idx))
    const id = decoded.slice(idx + 1).trim()
    if (Number.isNaN(date.getTime()) || !id) return null
    return { date, id }
  } catch {
    return null
  }
}

function encodeCursor(date: Date, id: string): string {
  return Buffer.from(`${date.toISOString()}|${id}`, 'utf8').toString('base64url')
}

export const GET = apiHandler(async (request: NextRequest) => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const ctx = await requireDealerPortalAuth(authResult)
  if (isErrorResponse(ctx)) return ctx

  if (!ctx.profile) {
    return NextResponse.json({ success: true, enrolled: false, items: [], nextCursor: null })
  }

  const sp = request.nextUrl.searchParams
  const limitRaw = Number(sp.get('limit') || '20')
  const limit = Math.min(50, Math.max(5, Number.isFinite(limitRaw) ? Math.floor(limitRaw) : 20))
  const statusFilter = sp.get('status')?.trim() || ''
  const tierFilter = sp.get('tier')?.trim() || ''
  const codeId = sp.get('codeId')?.trim() || ''
  const cursor = decodeCursor(sp.get('cursor'))

  const where = {
    dealerUserId: ctx.dealerUserId,
    ...(statusFilter && statusFilter !== 'all' ? { status: statusFilter } : {}),
    ...(tierFilter === '1' || tierFilter === '2' ? { tier: Number(tierFilter) } : {}),
    ...(codeId ? { referralCodeId: codeId } : {}),
    ...(cursor
      ? {
          OR: [
            { createdAt: { lt: cursor.date } },
            { createdAt: cursor.date, id: { lt: cursor.id } },
          ],
        }
      : {}),
  }

  const rows = await prisma.commissionLedger.findMany({
    where,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
  })

  const hasMore = rows.length > limit
  const pageRows = hasMore ? rows.slice(0, limit) : rows
  const lastRow = pageRows[pageRows.length - 1]

  return NextResponse.json({
    success: true,
    enrolled: true,
    isReadOnly: ctx.isReadOnly,
    items: pageRows.map((row) => ({
      id: row.id,
      tier: row.tier,
      entryKind: row.entryKind,
      orderKind: row.orderKind,
      codeUsedSnapshot: row.codeUsedSnapshot,
      orderNoMasked: row.orderNoMasked,
      customerCode: row.customerCode,
      displayReasonCode: row.displayReasonCode,
      basisFen: row.basisFen,
      rateBps: row.rateBps,
      amountCny: roundCny4(toMoneyNumber(row.amountCny)),
      status: row.status,
      unlockAt: row.unlockAt,
      unlockedAt: row.unlockedAt,
      riskReason: row.riskReason,
      createdAt: row.createdAt,
    })),
    nextCursor: hasMore && lastRow ? encodeCursor(lastRow.createdAt, lastRow.id) : null,
  })
})
