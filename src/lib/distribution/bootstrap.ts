import {
  registerOrderRefundedHook,
  registerOrderSettledHook,
  registerReferralDiscountResolver,
} from '@/lib/payments/service'
import {
  calculateReferralDiscountForOrder,
  handleOrderRefundedForDistribution,
  handleOrderSettledForDistribution,
} from './commission'

let registered = false

export function ensureDistributionHooksRegistered() {
  if (registered) return
  registered = true
  registerReferralDiscountResolver(calculateReferralDiscountForOrder)
  registerOrderSettledHook(handleOrderSettledForDistribution)
  registerOrderRefundedHook(handleOrderRefundedForDistribution)
}
