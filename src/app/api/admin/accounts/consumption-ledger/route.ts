import { NextRequest, NextResponse } from 'next/server'
import { apiHandler } from '@/lib/api-errors'
import { isErrorResponse, requireSuperAdminAuth } from '@/lib/api-auth'
import {
  listAdminInviteIssuers,
  listAdminUserConsumptionLedger,
  paginateAdminLedgerItems,
  resolveStatsRange,
} from '@/lib/invites/issuer-stats'

function parsePositiveInt(raw: string | null): number | undefined {
  if (!raw) return undefined
  const n = Number.parseInt(raw, 10)
  return Number.isFinite(n) && n > 0 ? n : undefined
}

/**
 * GET /api/admin/accounts/consumption-ledger
 * Reconciliation consumption ledger for Platform Admin with strict separation and pagination:
 * 1) `teamLedger`: team workspaces (owner + members grouped & reconcilable)
 * 2) `personalLedger`: standalone C2C personal accounts + invite attribution
 * 3) `issuerLedger`: whitelisted invite issuers & each student's consumption
 * 4) `reconciliation` & backwards-compatible `userLedger`
 */
export const GET = apiHandler(async (request: NextRequest) => {
  const authResult = await requireSuperAdminAuth()
  if (isErrorResponse(authResult)) return authResult

  const sp = request.nextUrl.searchParams
  const q = sp.get('q')
  const range = resolveStatsRange(sp.get('range') || 'all')
  const activeOnly = sp.get('activeOnly') === '1' || sp.get('activeOnly') === 'true'
  const page = parsePositiveInt(sp.get('page'))
  const pageSize = parsePositiveInt(sp.get('pageSize'))

  const teamPage = parsePositiveInt(sp.get('teamPage')) ?? page
  const teamPageSize = parsePositiveInt(sp.get('teamPageSize')) ?? pageSize
  const personalPage = parsePositiveInt(sp.get('personalPage')) ?? page
  const personalPageSize = parsePositiveInt(sp.get('personalPageSize')) ?? pageSize
  const issuerPage = parsePositiveInt(sp.get('issuerPage')) ?? page
  const issuerPageSize = parsePositiveInt(sp.get('issuerPageSize')) ?? pageSize

  const [ledgerData, allIssuers] = await Promise.all([
    listAdminUserConsumptionLedger({
      q,
      range,
      activeOnly,
      teamPage,
      teamPageSize,
      personalPage,
      personalPageSize,
    }),
    listAdminInviteIssuers(q, range),
  ])

  const filteredIssuers = activeOnly
    ? allIssuers.filter((item) => (
        range.key === 'all'
          ? (item.totalConsumedCny > 0 || (item.ownConsumedCny ?? 0) > 0)
          : ((item.periodConsumedCny ?? 0) > 0 || (item.ownPeriodConsumedCny ?? 0) > 0)
      ))
    : allIssuers

  const issuerPaginated = paginateAdminLedgerItems(filteredIssuers, issuerPage, issuerPageSize, 10)

  const issuerTotalStudents = allIssuers.reduce((sum, item) => sum + item.redeemedCount, 0)
  const issuerStudentsConsumedCny = Math.round(allIssuers.reduce((sum, item) => sum + item.totalConsumedCny, 0) * 100) / 100
  const issuerStudentsPeriodConsumedCny = Math.round(allIssuers.reduce((sum, item) => sum + (item.periodConsumedCny ?? 0), 0) * 100) / 100
  const issuerOwnConsumedCny = Math.round(allIssuers.reduce((sum, item) => sum + (item.ownConsumedCny ?? 0), 0) * 100) / 100

  return NextResponse.json(
    {
      success: true,
      range: range.key,
      reconciliation: ledgerData.reconciliation,
      teamLedger: ledgerData.teamLedger,
      personalLedger: ledgerData.personalLedger,
      userLedger: {
        range: ledgerData.range,
        summary: ledgerData.summary,
        users: ledgerData.users,
      },
      issuerLedger: {
        range: range.key,
        summary: {
          totalIssuers: allIssuers.length,
          filteredIssuers: filteredIssuers.length,
          activeIssuers: allIssuers.filter((item) => item.enabled).length,
          totalStudents: issuerTotalStudents,
          ownConsumedCny: issuerOwnConsumedCny,
          ownConsumedPoints: Math.round(issuerOwnConsumedCny * 100),
          studentsConsumedCny: issuerStudentsConsumedCny,
          studentsConsumedPoints: Math.round(issuerStudentsConsumedCny * 100),
          studentsPeriodConsumedCny: issuerStudentsPeriodConsumedCny,
          studentsPeriodConsumedPoints: Math.round(issuerStudentsPeriodConsumedCny * 100),
        },
        pagination: issuerPaginated.pagination,
        issuers: issuerPaginated.items,
      },
    },
    { headers: { 'Cache-Control': 'private, no-store, max-age=0' } },
  )
})
