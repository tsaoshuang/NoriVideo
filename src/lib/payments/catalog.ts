import { prisma } from '@/lib/prisma'

export type MembershipTierKey = 'free' | 'creator' | 'pro' | 'studio' | 'vip_95' | 'vip_90'
export type PaidMembershipTierKey = Exclude<MembershipTierKey, 'free'>

export interface ProductPlanSeed {
  code: string
  kind: 'membership_monthly' | 'membership_yearly' | 'credit_pack' | 'seat_addon'
  tier: MembershipTierKey | 'pack' | 'addon'
  billingCycle: 'monthly' | 'yearly' | 'once'
  name: string
  description: string
  priceFen: number
  listPriceFen: number | null
  /** For tiered credit packs, stores base points (1:100 of priceFen); total granted = monthlyPoints + bonusPoints */
  monthlyPoints: number
  /** For tiered credit packs, stores extra bonus points; for legacy packs without monthlyPoints, stores base points */
  bonusPoints: number
  discountRate: number
  seatLimit: number | null
  rolloverMultiplier: number
  packBonusRate: number
  isAhaOffer: boolean
  sortOrder: number
  metadata?: Record<string, unknown>
}

export const MEMBERSHIP_TIER_RANK: Record<MembershipTierKey, number> = {
  free: 0,
  creator: 1,
  vip_95: 2,
  pro: 3,
  studio: 4,
  vip_90: 5,
}

export interface MembershipTierPolicy {
  tier: MembershipTierKey
  label: string
  maxConcurrency: number
  queuePriority: number
  maxBatchSize: number
  allow1080p: boolean
  allowIntlModels: boolean
  watermarkFree: boolean
  packBonusRate: number
  discountRate: number
  rolloverMultiplier: number
  defaultSeatLimit: number
}

const UNIFIED_BASE_POLICY = {
  maxConcurrency: 20,
  queuePriority: 5,
  maxBatchSize: 50,
  allow1080p: true,
  allowIntlModels: true,
  watermarkFree: true,
  packBonusRate: 0,
  discountRate: 1.0,
  rolloverMultiplier: 1.0,
} as const

/**
 * 全站彻底取消会员等级与消费折扣差异：
 * 所有用户均享受统一 1.0x 单价与相同模型/分辨率/并发权益。
 */
export const MEMBERSHIP_TIER_POLICIES: Record<MembershipTierKey, MembershipTierPolicy> = {
  free: {
    tier: 'free',
    label: '标准账号',
    ...UNIFIED_BASE_POLICY,
    defaultSeatLimit: 1,
  },
  creator: {
    tier: 'creator',
    label: '标准账号',
    ...UNIFIED_BASE_POLICY,
    defaultSeatLimit: 1,
  },
  pro: {
    tier: 'pro',
    label: '标准账号',
    ...UNIFIED_BASE_POLICY,
    defaultSeatLimit: 1,
  },
  studio: {
    tier: 'studio',
    label: '团队账号',
    ...UNIFIED_BASE_POLICY,
    defaultSeatLimit: 5,
  },
  vip_95: {
    tier: 'vip_95',
    label: '标准账号',
    ...UNIFIED_BASE_POLICY,
    defaultSeatLimit: 1,
  },
  vip_90: {
    tier: 'vip_90',
    label: '标准账号',
    ...UNIFIED_BASE_POLICY,
    defaultSeatLimit: 5,
  },
}

/**
 * 在售三档标准永久算力包 + 自定义充值（全站统一单价，无会员等级与折扣差异）
 */
export const ACTIVE_PRODUCT_PLANS: readonly ProductPlanSeed[] = [
  {
    code: 'pack_98',
    kind: 'credit_pack',
    tier: 'pack',
    billingCycle: 'once',
    name: '98 元入门包',
    description: '9,800 永久积分（基础 9,800，永不过期，全站统一单价通用）',
    priceFen: 9800,
    listPriceFen: null,
    monthlyPoints: 9800,
    bonusPoints: 0,
    discountRate: 1.0,
    seatLimit: null,
    rolloverMultiplier: 1.0,
    packBonusRate: 0,
    isAhaOffer: false,
    sortOrder: 10,
    metadata: {
      tierTag: '入门体验',
      basePoints: 9800,
      bonusPoints: 0,
      totalPoints: 9800,
    },
  },
  {
    code: 'pack_998',
    kind: 'credit_pack',
    tier: 'pack',
    billingCycle: 'once',
    name: '998 元创作者包',
    description: '103,800 永久积分（基础 99,800 + 加赠 4,000，约 +4%，永不过期）',
    priceFen: 99800,
    listPriceFen: null,
    monthlyPoints: 99800,
    bonusPoints: 4000,
    discountRate: 1.0,
    seatLimit: null,
    rolloverMultiplier: 1.0,
    packBonusRate: 0,
    isAhaOffer: false,
    sortOrder: 20,
    metadata: {
      tierTag: '创作者主力',
      badge: '推荐 · 赠 4,000 分',
      recommended: true,
      bonusPercent: 4,
      basePoints: 99800,
      bonusPoints: 4000,
      totalPoints: 103800,
    },
  },
  {
    code: 'pack_9998',
    kind: 'credit_pack',
    tier: 'pack',
    billingCycle: 'once',
    name: '9,998 元工作室包',
    description: '1,079,800 永久积分（基础 999,800 + 加赠 80,000，约 +8%，永不过期）',
    priceFen: 999800,
    listPriceFen: null,
    monthlyPoints: 999800,
    bonusPoints: 80000,
    discountRate: 1.0,
    seatLimit: null,
    rolloverMultiplier: 1.0,
    packBonusRate: 0,
    isAhaOffer: false,
    sortOrder: 30,
    metadata: {
      tierTag: '工作室大额',
      badge: '最高加赠 +8%',
      bonusPercent: 8,
      basePoints: 999800,
      bonusPoints: 80000,
      totalPoints: 1079800,
    },
  },
  {
    code: 'custom_topup',
    kind: 'credit_pack',
    tier: 'pack',
    billingCycle: 'once',
    name: '自定义积分充值',
    description: '按人民币 1:100 实时充入当前账号（¥10 ~ ¥50,000，永久有效，无加赠）',
    priceFen: 1000,
    listPriceFen: null,
    monthlyPoints: 0,
    bonusPoints: 1000,
    discountRate: 1.0,
    seatLimit: null,
    rolloverMultiplier: 1.0,
    packBonusRate: 0,
    isAhaOffer: false,
    sortOrder: 40,
    metadata: { customAmount: true, minFen: 1000, maxFen: 5_000_000 },
  },
] as const

/**
 * 历史兼容套餐目录：仅用于历史订单展示与既有数据查询，不再出现在在售充值列表中。
 */
export const LEGACY_PRODUCT_PLANS: readonly ProductPlanSeed[] = [
  {
    code: 'creator_monthly',
    kind: 'membership_monthly',
    tier: 'creator',
    billingCycle: 'monthly',
    name: 'Creator 月度包（历史）',
    description: '历史套餐（已停止新购）',
    priceFen: 9900,
    listPriceFen: 12900,
    monthlyPoints: 8000,
    bonusPoints: 0,
    discountRate: 1.0,
    seatLimit: 1,
    rolloverMultiplier: 1.0,
    packBonusRate: 0,
    isAhaOffer: false,
    sortOrder: 110,
    metadata: { legacy: true },
  },
  {
    code: 'creator_aha_monthly',
    kind: 'membership_monthly',
    tier: 'creator',
    billingCycle: 'monthly',
    name: 'Creator 首月特惠（历史）',
    description: '历史套餐（已停止新购）',
    priceFen: 7900,
    listPriceFen: 9900,
    monthlyPoints: 8000,
    bonusPoints: 500,
    discountRate: 1.0,
    seatLimit: 1,
    rolloverMultiplier: 1.0,
    packBonusRate: 0,
    isAhaOffer: true,
    sortOrder: 115,
    metadata: { legacy: true },
  },
  {
    code: 'creator_yearly',
    kind: 'membership_yearly',
    tier: 'creator',
    billingCycle: 'yearly',
    name: 'Creator 年度包（历史）',
    description: '历史套餐（已停止新购）',
    priceFen: 94800,
    listPriceFen: 118800,
    monthlyPoints: 8000,
    bonusPoints: 1000,
    discountRate: 1.0,
    seatLimit: 1,
    rolloverMultiplier: 1.0,
    packBonusRate: 0,
    isAhaOffer: false,
    sortOrder: 120,
    metadata: { legacy: true },
  },
  {
    code: 'pro_monthly',
    kind: 'membership_monthly',
    tier: 'pro',
    billingCycle: 'monthly',
    name: 'Pro 月度包（历史）',
    description: '历史套餐（已停止新购）',
    priceFen: 29900,
    listPriceFen: 36900,
    monthlyPoints: 25000,
    bonusPoints: 0,
    discountRate: 1.0,
    seatLimit: 1,
    rolloverMultiplier: 2.0,
    packBonusRate: 0,
    isAhaOffer: false,
    sortOrder: 130,
    metadata: { legacy: true },
  },
  {
    code: 'pro_yearly',
    kind: 'membership_yearly',
    tier: 'pro',
    billingCycle: 'yearly',
    name: 'Pro 年度包（历史）',
    description: '历史套餐（已停止新购）',
    priceFen: 286800,
    listPriceFen: 358800,
    monthlyPoints: 25000,
    bonusPoints: 3000,
    discountRate: 1.0,
    seatLimit: 1,
    rolloverMultiplier: 2.0,
    packBonusRate: 0,
    isAhaOffer: false,
    sortOrder: 140,
    metadata: { legacy: true },
  },
  {
    code: 'studio_monthly',
    kind: 'membership_monthly',
    tier: 'studio',
    billingCycle: 'monthly',
    name: 'Studio 月度包（历史）',
    description: '历史套餐（已停止新购）',
    priceFen: 99900,
    listPriceFen: 129900,
    monthlyPoints: 82000,
    bonusPoints: 0,
    discountRate: 1.0,
    seatLimit: 5,
    rolloverMultiplier: 2.0,
    packBonusRate: 0,
    isAhaOffer: false,
    sortOrder: 150,
    metadata: { legacy: true },
  },
  {
    code: 'studio_yearly',
    kind: 'membership_yearly',
    tier: 'studio',
    billingCycle: 'yearly',
    name: 'Studio 年度包（历史）',
    description: '历史套餐（已停止新购）',
    priceFen: 958800,
    listPriceFen: 1198800,
    monthlyPoints: 82000,
    bonusPoints: 10000,
    discountRate: 1.0,
    seatLimit: 5,
    rolloverMultiplier: 2.0,
    packBonusRate: 0,
    isAhaOffer: false,
    sortOrder: 160,
    metadata: { legacy: true },
  },
  {
    code: 'vip_1000_95',
    kind: 'credit_pack',
    tier: 'pack',
    billingCycle: 'once',
    name: '历史算力充值 ¥1,000',
    description: '历史充值档位（已下线，仅用于历史订单展示）',
    priceFen: 100_000,
    listPriceFen: null,
    monthlyPoints: 100_000,
    bonusPoints: 0,
    discountRate: 1.0,
    seatLimit: null,
    rolloverMultiplier: 1.0,
    packBonusRate: 0,
    isAhaOffer: false,
    sortOrder: 206,
    metadata: { legacy: true },
  },
  {
    code: 'vip_5000_90',
    kind: 'credit_pack',
    tier: 'pack',
    billingCycle: 'once',
    name: '历史算力充值 ¥5,000',
    description: '历史充值档位（已下线，仅用于历史订单展示）',
    priceFen: 500_000,
    listPriceFen: null,
    monthlyPoints: 500_000,
    bonusPoints: 0,
    discountRate: 1.0,
    seatLimit: null,
    rolloverMultiplier: 1.0,
    packBonusRate: 0,
    isAhaOffer: false,
    sortOrder: 207,
    metadata: { legacy: true },
  },
  {
    code: 'pack_29',
    kind: 'credit_pack',
    tier: 'pack',
    billingCycle: 'once',
    name: '历史积分包 ¥29',
    description: '2,900 永久积分（历史档位）',
    priceFen: 2900,
    listPriceFen: null,
    monthlyPoints: 2900,
    bonusPoints: 0,
    discountRate: 1.0,
    seatLimit: null,
    rolloverMultiplier: 1.0,
    packBonusRate: 0,
    isAhaOffer: false,
    sortOrder: 210,
    metadata: { legacy: true },
  },
  {
    code: 'pack_99',
    kind: 'credit_pack',
    tier: 'pack',
    billingCycle: 'once',
    name: '历史积分包 ¥99',
    description: '9,900 永久积分（历史档位）',
    priceFen: 9900,
    listPriceFen: null,
    monthlyPoints: 9900,
    bonusPoints: 0,
    discountRate: 1.0,
    seatLimit: null,
    rolloverMultiplier: 1.0,
    packBonusRate: 0,
    isAhaOffer: false,
    sortOrder: 220,
    metadata: { legacy: true },
  },
  {
    code: 'pack_299',
    kind: 'credit_pack',
    tier: 'pack',
    billingCycle: 'once',
    name: '历史积分包 ¥299',
    description: '29,900 永久积分（历史档位）',
    priceFen: 29900,
    listPriceFen: null,
    monthlyPoints: 29900,
    bonusPoints: 0,
    discountRate: 1.0,
    seatLimit: null,
    rolloverMultiplier: 1.0,
    packBonusRate: 0,
    isAhaOffer: false,
    sortOrder: 230,
    metadata: { legacy: true },
  },
  {
    code: 'pack_999',
    kind: 'credit_pack',
    tier: 'pack',
    billingCycle: 'once',
    name: '历史算力包 ¥999',
    description: '99,900 永久积分（历史档位）',
    priceFen: 99900,
    listPriceFen: null,
    monthlyPoints: 99900,
    bonusPoints: 0,
    discountRate: 1.0,
    seatLimit: null,
    rolloverMultiplier: 1.0,
    packBonusRate: 0,
    isAhaOffer: false,
    sortOrder: 240,
    metadata: { legacy: true },
  },
  {
    code: 'seat_addon_monthly',
    kind: 'seat_addon',
    tier: 'addon',
    billingCycle: 'monthly',
    name: '团队增购席位（+1 席/月）',
    description: '为团队工作区增购 1 个协作者席位',
    priceFen: 9900,
    listPriceFen: null,
    monthlyPoints: 0,
    bonusPoints: 0,
    discountRate: 1.0,
    seatLimit: 1,
    rolloverMultiplier: 1.0,
    packBonusRate: 0,
    isAhaOffer: false,
    sortOrder: 250,
    metadata: { legacy: true },
  },
] as const

export const PRODUCT_PLANS: readonly ProductPlanSeed[] = [
  ...ACTIVE_PRODUCT_PLANS,
  ...LEGACY_PRODUCT_PLANS,
] as const

const ACTIVE_PLAN_CODE_SET = new Set<string>(ACTIVE_PRODUCT_PLANS.map((plan) => plan.code))

const PLAN_BY_CODE = new Map<string, ProductPlanSeed>(
  PRODUCT_PLANS.map((plan) => [plan.code, plan]),
)

export function listActiveProductPlans(): ProductPlanSeed[] {
  return ACTIVE_PRODUCT_PLANS.map((plan) => ({ ...plan }))
}

export function isActiveProductPlanCode(code: string): boolean {
  return ACTIVE_PLAN_CODE_SET.has(code.trim())
}

export function getProductPlanSeed(code: string): ProductPlanSeed | null {
  return PLAN_BY_CODE.get(code.trim()) || null
}

export function normalizeMembershipTier(tier: unknown): MembershipTierKey {
  if (tier === 'creator' || tier === 'pro' || tier === 'studio' || tier === 'vip_95' || tier === 'vip_90') return tier
  return 'free'
}

export function getMembershipTierPolicy(tier: unknown): MembershipTierPolicy {
  return MEMBERSHIP_TIER_POLICIES[normalizeMembershipTier(tier)]
}

export function isSubscriptionPlan(plan: Pick<ProductPlanSeed, 'kind'>): boolean {
  return plan.kind === 'membership_monthly' || plan.kind === 'membership_yearly'
}

export async function ensureProductPlansSeeded() {
  if (typeof prisma.productPlan?.upsert !== 'function') {
    return PRODUCT_PLANS
  }
  await prisma.$transaction(
    PRODUCT_PLANS.map((plan) => {
      const active = ACTIVE_PLAN_CODE_SET.has(plan.code)
      return prisma.productPlan.upsert({
        where: { code: plan.code },
        create: {
          code: plan.code,
          kind: plan.kind,
          tier: plan.tier,
          billingCycle: plan.billingCycle,
          name: plan.name,
          description: plan.description,
          priceFen: plan.priceFen,
          listPriceFen: plan.listPriceFen,
          monthlyPoints: plan.monthlyPoints,
          bonusPoints: plan.bonusPoints,
          discountRate: plan.discountRate,
          seatLimit: plan.seatLimit,
          rolloverMultiplier: plan.rolloverMultiplier,
          packBonusRate: plan.packBonusRate,
          isAhaOffer: plan.isAhaOffer,
          active,
          sortOrder: plan.sortOrder,
          ...(plan.metadata ? { metadata: plan.metadata as object } : {}),
        },
        update: {
          kind: plan.kind,
          tier: plan.tier,
          billingCycle: plan.billingCycle,
          name: plan.name,
          description: plan.description,
          priceFen: plan.priceFen,
          listPriceFen: plan.listPriceFen,
          monthlyPoints: plan.monthlyPoints,
          bonusPoints: plan.bonusPoints,
          discountRate: plan.discountRate,
          seatLimit: plan.seatLimit,
          rolloverMultiplier: plan.rolloverMultiplier,
          packBonusRate: plan.packBonusRate,
          isAhaOffer: plan.isAhaOffer,
          active,
          sortOrder: plan.sortOrder,
          ...(plan.metadata ? { metadata: plan.metadata as object } : {}),
        },
      })
    }),
  )
  return PRODUCT_PLANS
}

export async function getProductPlanByCode(code: string): Promise<ProductPlanSeed | null> {
  if (typeof prisma.productPlan?.findUnique === 'function') {
    const dbPlan = await prisma.productPlan.findUnique({ where: { code } })
    if (dbPlan && dbPlan.active) {
      return {
        code: dbPlan.code,
        kind: dbPlan.kind as ProductPlanSeed['kind'],
        tier: dbPlan.tier as ProductPlanSeed['tier'],
        billingCycle: (dbPlan.billingCycle || 'once') as ProductPlanSeed['billingCycle'],
        name: dbPlan.name,
        description: dbPlan.description || '',
        priceFen: dbPlan.priceFen,
        listPriceFen: dbPlan.listPriceFen,
        monthlyPoints: dbPlan.monthlyPoints,
        bonusPoints: dbPlan.bonusPoints,
        discountRate: Number(dbPlan.discountRate),
        seatLimit: dbPlan.seatLimit,
        rolloverMultiplier: Number(dbPlan.rolloverMultiplier),
        packBonusRate: Number(dbPlan.packBonusRate),
        isAhaOffer: dbPlan.isAhaOffer,
        sortOrder: dbPlan.sortOrder,
        ...(dbPlan.metadata && typeof dbPlan.metadata === 'object'
          ? { metadata: dbPlan.metadata as Record<string, unknown> }
          : {}),
      }
    }
  }
  return getProductPlanSeed(code)
}
