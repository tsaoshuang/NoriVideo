import { NextResponse } from 'next/server'
import { hasAccountPermissions, isManagementRole, normalizeAccountRole } from '@/lib/account/permissions'
import type { AuthSession } from '@/lib/api-auth'
import type { BatchItemDTO, BatchRunDTO } from './types'
import { directionNotices } from './direction-notices'
import { repairCandidates } from './board-repair'

// Only project reports at the HTTP boundary. Workers need the original evidence
// for questions, input checks, replay and no-charge assembly.
function summaries(reports: BatchItemDTO['stageOutputs']['packageReports'], item: BatchItemDTO) {
  if (!reports) return undefined
  return Object.fromEntries(
    Object.entries(reports).flatMap(([stage, report]) => {
      if (!report) return []
      const { skillId, version, requests, limit, resumedFrom, failureCostCny, segmentCount, question } = report
      const failed = Boolean(
        report.failure || item.stageStates?.[stage as keyof typeof item.stageStates]?.status === 'failed',
      )
      const freeAssembly =
        failed &&
        stage === 'storyboard' &&
        !!segmentCount &&
        !!report.segmentPlanKey &&
        (report.segments?.length === segmentCount || Boolean(repairCandidates(report, item)))
      const actualPreloadCount = Array.isArray(report.injectedPaths)
        ? new Set(report.injectedPaths).size
        : typeof report.preloadCount === 'number'
          ? report.preloadCount
          : report.preloaded?.length ?? 0
      const declaredPreloadCount = report.declaredPreloadCount ?? report.preloaded?.length ?? 0
      return [
        [
          stage,
          {
            skillId,
            version,
            requests,
            limit,
            resumedFrom,
            failureCostCny,
            segmentCount,
            freeAssembly,
            preloadCount: actualPreloadCount,
            declaredPreloadCount,
            deliveryCount: new Set(report.guide?.deliveries?.flatMap((row) => row.paths)).size,
            ...(failed ? { failure: '上次执行未完成' } : {}),
            ...(question ? { question: { id: question.id, text: question.text } } : {}),
            ...(stage === 'storyboard' && report.directions ? { directionNotices: directionNotices(report.directions) } : {}),
            turns: [],
            preloaded: [],
            issues: [],
            events: [],
          },
        ],
      ]
    }),
  )
}

function publicItem(item: BatchItemDTO) {
  const outputs = item.stageOutputs
  if (!outputs?.packageReports && !outputs?.packageFailures && !outputs?.legacyBoardCheckpoint) return item
  return {
    ...item,
    stageOutputs: {
      ...outputs,
      legacyBoardCheckpoint: undefined,
      packageReports: summaries(outputs.packageReports, item),
      packageFailures: summaries(outputs.packageFailures, item),
    },
  }
}

function publicRun(run: BatchRunDTO) {
  return run.items ? { ...run, items: run.items.map(publicItem) } : run
}

export function workflowJson(session: AuthSession, data: Record<string, unknown>, init?: ResponseInit) {
  const user = session.user
  if (isManagementRole(normalizeAccountRole(user.role)) && hasAccountPermissions(user, ['admin'])) {
    return NextResponse.json(data, init)
  }
  const body = { ...data }
  if (body.run) body.run = publicRun(body.run as BatchRunDTO)
  if (Array.isArray(body.runs)) body.runs = body.runs.map(publicRun)
  if (body.item) body.item = publicItem(body.item as BatchItemDTO)
  if (Array.isArray(body.addedItems)) body.addedItems = body.addedItems.map(publicItem)
  return NextResponse.json(body, init)
}
