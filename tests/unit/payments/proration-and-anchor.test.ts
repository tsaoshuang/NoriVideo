import { describe, expect, it } from 'vitest'
import { advanceAnchoredBillingDate, computeUpgradeResidualFen } from '@/lib/payments/proration'

describe('proration dual-factor residual & month-end anchor alignment (Corner Case #5)', () => {
  it('calculates dual-factor residual using full unissued yearly cycles + min(timeRatio, pointRatio) of current cycle', () => {
    // Creator Yearly ¥948 (94800 fen, 12 cycles -> 7900 fen / cycle)
    // User used half of month 1 days (15/30 = 0.5) AND spent 75% of month 1 points (2000/8000 = 0.25 remaining)
    // Current period factor = min(0.5, 0.25) = 0.25 -> 1975 fen, plus 11 unissued cycles = 86900 fen -> total 88875 fen
    const residual = computeUpgradeResidualFen({
      paidFen: 94800,
      totalCycles: 12,
      remainingUnissuedCycles: 11,
      periodRemainingDays: 15,
      periodTotalDays: 30,
      currentBucketRemainingPoints: 2000,
      currentBucketInitialPoints: 8000,
    })
    expect(residual).toBe(88875)

    // Opposite extreme: time barely elapsed (29/30 remaining) but points already depleted (0/8000)
    // Anti-arbitrage: current cycle residual = 0! Only 11 unissued cycles refund = 86900 fen
    const drainedCurrent = computeUpgradeResidualFen({
      paidFen: 94800,
      totalCycles: 12,
      remainingUnissuedCycles: 11,
      periodRemainingDays: 29,
      periodTotalDays: 30,
      currentBucketRemainingPoints: 0,
      currentBucketInitialPoints: 8000,
    })
    expect(drainedCurrent).toBe(86900)
  })

  it('aligns month-end anchor 31 across Feb 28/29 and snaps back to Mar 31', () => {
    // Anchored at 31 starting 2025-01-31 (month 0 = Jan, non-leap year)
    const c1 = advanceAnchoredBillingDate(31, 2025, 0, 1)
    expect(c1.toISOString().slice(0, 10)).toBe('2025-02-28')

    // Snaps BACK to Mar 31 instead of permanently drifting to 28th!
    const c2 = advanceAnchoredBillingDate(31, 2025, 0, 2)
    expect(c2.toISOString().slice(0, 10)).toBe('2025-03-31')

    // Apr 30 then May 31
    const c3 = advanceAnchoredBillingDate(31, 2025, 0, 3)
    expect(c3.toISOString().slice(0, 10)).toBe('2025-04-30')
    const c4 = advanceAnchoredBillingDate(31, 2025, 0, 4)
    expect(c4.toISOString().slice(0, 10)).toBe('2025-05-31')

    // Leap year Feb 2024 -> Feb 29 then Mar 31
    const leapFeb = advanceAnchoredBillingDate(31, 2024, 0, 1)
    expect(leapFeb.toISOString().slice(0, 10)).toBe('2024-02-29')
    const leapMar = advanceAnchoredBillingDate(31, 2024, 0, 2)
    expect(leapMar.toISOString().slice(0, 10)).toBe('2024-03-31')
  })
})
