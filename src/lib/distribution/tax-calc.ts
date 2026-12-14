import { roundMoney } from '@/lib/billing/money'

/**
 * China statutory monthly labor-service remuneration withholding tax calculator.
 * Shared pure module (safe for both server settlement and client preview UI).
 */
export function computeCumulativeLaborTaxCny(cumulativeGrossCny: number): number {
  const gross = roundMoney(Math.max(0, cumulativeGrossCny), 2)
  if (gross <= 800) {
    return 0
  }
  if (gross <= 4000) {
    return roundMoney((gross - 800) * 0.2, 2)
  }
  const taxableIncome = gross * 0.8
  if (taxableIncome <= 20_000) {
    return roundMoney(taxableIncome * 0.2, 2)
  }
  if (taxableIncome <= 50_000) {
    return roundMoney(taxableIncome * 0.3 - 2000, 2)
  }
  return roundMoney(taxableIncome * 0.4 - 7000, 2)
}

export function computeConsolidatedLaborTax(input: {
  priorMonthGrossCny: number
  priorMonthTaxCny: number
  requestGrossCny: number
}) {
  const priorGross = roundMoney(Math.max(0, input.priorMonthGrossCny), 2)
  const priorTax = roundMoney(Math.max(0, input.priorMonthTaxCny), 2)
  const requestGross = roundMoney(Math.max(0, input.requestGrossCny), 2)

  const cumulativeGrossCny = roundMoney(priorGross + requestGross, 2)
  const cumulativeTaxCny = computeCumulativeLaborTaxCny(cumulativeGrossCny)
  const taxCny = roundMoney(Math.max(0, cumulativeTaxCny - priorTax), 2)
  const netCny = roundMoney(Math.max(0, requestGross - taxCny), 2)

  return {
    priorMonthGrossCny: priorGross,
    priorMonthTaxCny: priorTax,
    cumulativeGrossCny,
    cumulativeTaxCny,
    taxCny,
    netCny,
    formula: 'china_labor_remuneration_consolidated_monthly',
  }
}
