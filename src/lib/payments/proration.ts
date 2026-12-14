export interface UpgradeResidualInput {
  paidFen: number
  totalCycles: number
  remainingUnissuedCycles: number
  periodRemainingDays: number
  periodTotalDays: number
  currentBucketRemainingPoints: number
  currentBucketInitialPoints: number
}

/**
 * Corner Case #5 dual-factor upgrade residual calculation:
 * 1) Full unissued yearly cycles retain 100% of their per-cycle fee.
 * 2) Current active period retains min(timeRatio, remainingPointsRatio) of 1 cycle.
 */
export function computeUpgradeResidualFen(input: UpgradeResidualInput): number {
  const paidFen = Math.max(0, Math.floor(Number(input.paidFen) || 0))
  const totalCycles = Math.max(1, Math.floor(Number(input.totalCycles) || 1))
  if (paidFen <= 0) return 0

  const perCycleFen = paidFen / totalCycles
  const unissuedCycles = Math.max(0, Math.min(totalCycles - 1, Math.floor(Number(input.remainingUnissuedCycles) || 0)))
  const unissuedResidualFen = unissuedCycles * perCycleFen

  const periodTotalDays = Math.max(1, Number(input.periodTotalDays) || 30)
  const periodRemainingDays = Math.max(0, Math.min(periodTotalDays, Number(input.periodRemainingDays) || 0))
  const timeRatio = periodRemainingDays / periodTotalDays

  const initialPoints = Math.max(0, Number(input.currentBucketInitialPoints) || 0)
  const remainingPoints = Math.max(0, Number(input.currentBucketRemainingPoints) || 0)
  const pointsRatio = initialPoints > 0 ? Math.min(1, remainingPoints / initialPoints) : 0

  const currentPeriodFactor = Math.max(0, Math.min(timeRatio, pointsRatio))
  const currentPeriodResidualFen = perCycleFen * currentPeriodFactor

  return Math.max(0, Math.min(paidFen, Math.floor(unissuedResidualFen + currentPeriodResidualFen)))
}

/**
 * Corner Case #5 month-end anchor snapback:
 * Day 31 anchored at Jan 31 advances to Feb 28/29 for cycle 1, then snaps BACK to Mar 31 for cycle 2
 * instead of drifting permanently to the 28th.
 */
export function advanceAnchoredBillingDate(
  anchorDay: number,
  startYear: number,
  startMonthZeroBased: number,
  cyclesToAdd: number,
  referenceTime?: { hours: number; minutes: number; seconds: number; ms: number },
): Date {
  const totalMonths = startYear * 12 + startMonthZeroBased + Math.max(0, Math.floor(cyclesToAdd))
  const targetYear = Math.floor(totalMonths / 12)
  const targetMonth = ((totalMonths % 12) + 12) % 12
  const lastDayOfTargetMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate()
  const clampedDay = Math.max(1, Math.min(Math.floor(anchorDay), lastDayOfTargetMonth))
  return new Date(
    Date.UTC(
      targetYear,
      targetMonth,
      clampedDay,
      referenceTime?.hours ?? 0,
      referenceTime?.minutes ?? 0,
      referenceTime?.seconds ?? 0,
      referenceTime?.ms ?? 0,
    ),
  )
}

export function advanceAnchoredFromDate(anchorDay: number, fromDate: Date, cyclesToAdd: number): Date {
  return advanceAnchoredBillingDate(
    anchorDay,
    fromDate.getUTCFullYear(),
    fromDate.getUTCMonth(),
    cyclesToAdd,
    {
      hours: fromDate.getUTCHours(),
      minutes: fromDate.getUTCMinutes(),
      seconds: fromDate.getUTCSeconds(),
      ms: fromDate.getUTCMilliseconds(),
    },
  )
}
