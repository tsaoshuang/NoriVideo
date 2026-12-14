'use client'

import { useState } from 'react'
import { AppIcon } from '@/components/ui/icons'
import type { CodeRowItem } from './PartnerCodesTab'

export interface LedgerItem {
  id: string
  tier: number
  entryKind: string
  orderKind: string
  codeUsedSnapshot: string | null
  orderNoMasked: string
  customerCode: string
  displayReasonCode: string
  basisFen: number
  rateBps: number
  amountCny: number
  status: string
  unlockAt: string | null
  riskReason: string | null
  createdAt: string
}

export interface CrmCustomerItem {
  id: string
  customerCode: string
  nicknameMasked: string
  membershipTier: string
  codeUsedSnapshot: string
  sourceKind: string
  status: string
  boundAt: string
  lockedAt: string | null
  lockExpiresAt: string | null
  lockDaysLeft: number | null
  paidOrderCount: number
  totalPaidFen: number
  totalCommissionCny: number
  lastPaidAt: string | null
  potentialStudio: boolean
}

export interface SubDealerItem {
  subDealerCode: string
  level: string
  status: string
  joinedAt: string
  directCustomers: number
  l2CommissionCny: number
}

const REASON_LABELS: Record<string, string> = {
  DIRECT_SUB_FIRST: '学员首次开通会员',
  DIRECT_SUB_RENEW: '学员续费/升级会员',
  DIRECT_PACK: '学员购买加油包',
  STUDIO_UPGRADE_BOOST: 'Studio 升级激励奖励',
  L2_TRAINING_ALLOWANCE: '旗下讲师渠道津贴',
  REFUND_CLAWBACK: '订单退款扣回',
}

const LEDGER_STATUS_STYLE: Record<string, { text: string; cls: string }> = {
  FROZEN: { text: '结算保护期中', cls: 'border-amber-400/30 bg-amber-500/10 text-amber-300' },
  AVAILABLE: { text: '可提现', cls: 'border-emerald-400/30 bg-emerald-500/10 text-emerald-300' },
  CLAWED_BACK: { text: '已退款扣回', cls: 'border-red-400/30 bg-red-500/10 text-red-300' },
  RISK_HOLD: { text: '审核中', cls: 'border-orange-400/30 bg-orange-500/10 text-orange-300' },
  VOIDED: { text: '已取消', cls: 'border-zinc-500/30 bg-zinc-500/10 text-zinc-400' },
}

export function PartnerStudentsRevenueTab({
  wallet,
  codes,
  selectedCodeId,
  onSelectCodeId,
  crmItems,
  crmHasMore,
  loadingCrm,
  onLoadMoreCrm,
  ledgerItems,
  ledgerStatus,
  ledgerHasMore,
  loadingLedger,
  onChangeLedgerStatus,
  onLoadMoreLedger,
  subDealers,
  enterpriseRecruitEligible,
}: {
  wallet: {
    frozenCny: number
    withdrawableCny: number
    totalEarnedCny: number
    totalWithdrawnCny: number
    totalConvertedToCreditsCny: number
  } | null
  codes: CodeRowItem[]
  selectedCodeId: string
  onSelectCodeId: (codeId: string) => void
  crmItems: CrmCustomerItem[]
  crmHasMore: boolean
  loadingCrm: boolean
  onLoadMoreCrm: () => void
  ledgerItems: LedgerItem[]
  ledgerStatus: string
  ledgerHasMore: boolean
  loadingLedger: boolean
  onChangeLedgerStatus: (status: string) => void
  onLoadMoreLedger: () => void
  subDealers: SubDealerItem[]
  enterpriseRecruitEligible: boolean
}) {
  const [view, setView] = useState<'students' | 'ledger' | 'subdealers'>('students')
  const customerCodes = codes.filter((c) => c.purpose === 'CUSTOMER_REF')

  return (
    <div className="space-y-6">
      {/* Clean 3-card earnings summary */}
      {wallet ? (
        <div className="grid gap-4 sm:grid-cols-3">
          <div className="rounded-[16px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)] p-5">
            <div className="text-[12px] text-[var(--fos-text-3)]">可提现收益</div>
            <div className="mt-2 text-[26px] font-bold tabular-nums text-emerald-300">
              ¥{wallet.withdrawableCny.toFixed(2)}
            </div>
            <div className="mt-1 text-[11px] text-[var(--fos-text-4)]">可随时提现或 1.1 倍兑换永久积分</div>
          </div>
          <div className="rounded-[16px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)] p-5">
            <div className="text-[12px] text-[var(--fos-text-3)]">结算保护期中</div>
            <div className="mt-2 text-[26px] font-bold tabular-nums text-amber-300">
              ¥{wallet.frozenCny.toFixed(2)}
            </div>
            <div className="mt-1 text-[11px] text-[var(--fos-text-4)]">会员订单 15 天 / 加油包 7 天后自动转为可提现</div>
          </div>
          <div className="rounded-[16px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)] p-5">
            <div className="text-[12px] text-[var(--fos-text-3)]">累计已赚收益</div>
            <div className="mt-2 text-[26px] font-bold tabular-nums text-[var(--fos-text-1)]">
              ¥{wallet.totalEarnedCny.toFixed(2)}
            </div>
            <div className="mt-1 text-[11px] text-[var(--fos-text-4)]">
              已提现 ¥{wallet.totalWithdrawnCny.toFixed(2)} · 兑换积分 ¥{wallet.totalConvertedToCreditsCny.toFixed(2)}
            </div>
          </div>
        </div>
      ) : null}

      {/* Filter & Sub-view controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setView('students')}
            className={`fos-btn fos-btn-sm ${view === 'students' ? 'fos-btn-primary' : 'fos-btn-ghost'}`}
          >
            绑定学员 ({crmItems.length}{crmHasMore ? '+' : ''})
          </button>
          <button
            type="button"
            onClick={() => setView('ledger')}
            className={`fos-btn fos-btn-sm ${view === 'ledger' ? 'fos-btn-primary' : 'fos-btn-ghost'}`}
          >
            收益明细 ({ledgerItems.length}{ledgerHasMore ? '+' : ''})
          </button>
          {enterpriseRecruitEligible ? (
            <button
              type="button"
              onClick={() => setView('subdealers')}
              className={`fos-btn fos-btn-sm ${view === 'subdealers' ? 'fos-btn-primary' : 'fos-btn-ghost'}`}
            >
              旗下讲师 ({subDealers.length})
            </button>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[12px]">
          {view !== 'subdealers' ? (
            <label className="flex items-center gap-1.5">
              <span className="text-[var(--fos-text-3)]">按班期筛选：</span>
              <select
                value={selectedCodeId}
                onChange={(e) => onSelectCodeId(e.target.value)}
                data-testid="partner-cohort-filter"
                className="fos-input w-auto py-1 text-[12px]"
              >
                <option value="all">全部班期 / 分享码</option>
                {customerCodes.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label || (c.isPrimary ? '默认分享码' : c.code)} ({c.code})
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          {view === 'ledger' ? (
            <select
              value={ledgerStatus}
              onChange={(e) => onChangeLedgerStatus(e.target.value)}
              className="fos-input w-auto py-1 text-[12px]"
            >
              <option value="all">全部状态</option>
              <option value="FROZEN">结算保护期中</option>
              <option value="AVAILABLE">可提现</option>
              <option value="CLAWED_BACK">已退款扣回</option>
              <option value="RISK_HOLD">审核中</option>
            </select>
          ) : null}
        </div>
      </div>

      {/* View 1: Students CRM */}
      {view === 'students' ? (
        <div className="space-y-3">
          <div className="overflow-x-auto rounded-[16px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)]">
            <table className="w-full text-left text-[12px]">
              <thead className="border-b border-[var(--fos-border-soft)] text-[var(--fos-text-3)]">
                <tr>
                  <th className="px-4 py-3">学员编号 / 昵称</th>
                  <th className="px-4 py-3">来源分享码</th>
                  <th className="px-4 py-3">当前会员</th>
                  <th className="px-4 py-3">绑定状态</th>
                  <th className="px-4 py-3">付费单数 / 金额</th>
                  <th className="px-4 py-3 text-right">带来收益</th>
                </tr>
              </thead>
              <tbody>
                {crmItems.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-10 text-center text-[var(--fos-text-4)]">
                      {loadingCrm ? '正在加载学员数据…' : '当前筛选下暂无绑定学员，把分享码发到课程群后会自动记录'}
                    </td>
                  </tr>
                ) : crmItems.map((c) => (
                  <tr key={c.id} className="border-b border-[var(--fos-border-soft)]/50">
                    <td className="px-4 py-3">
                      <span className="font-mono font-semibold text-[var(--fos-text-1)]">{c.customerCode}</span>
                      <span className="ml-2 text-[var(--fos-text-4)]">{c.nicknameMasked}</span>
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px] text-indigo-300">{c.codeUsedSnapshot}</td>
                    <td className="px-4 py-3 uppercase text-[var(--fos-text-2)]">{c.membershipTier}</td>
                    <td className="px-4 py-3">
                      {c.status === 'LOCKED' ? (
                        <span className="inline-flex items-center gap-1 text-[11px] text-emerald-300">
                          <AppIcon name="lock" className="h-3 w-3" />
                          已锁定（剩余 {c.lockDaysLeft ?? 0} 天）
                        </span>
                      ) : (
                        <span className="text-[11px] text-amber-300">已注册，待首单付费</span>
                      )}
                    </td>
                    <td className="px-4 py-3 tabular-nums">
                      {c.paidOrderCount} 单 · ¥{(c.totalPaidFen / 100).toFixed(2)}
                    </td>
                    <td className="px-4 py-3 text-right font-semibold tabular-nums text-emerald-300">
                      ¥{c.totalCommissionCny.toFixed(2)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {crmHasMore ? (
            <div className="flex justify-center">
              <button type="button" disabled={loadingCrm} onClick={onLoadMoreCrm} className="fos-btn fos-btn-ghost fos-btn-sm">
                {loadingCrm ? '加载中…' : '加载更多学员'}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* View 2: Earnings Ledger */}
      {view === 'ledger' ? (
        <div className="space-y-3">
          <div className="overflow-x-auto rounded-[16px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)]">
            <table className="w-full text-left text-[12px]">
              <thead className="border-b border-[var(--fos-border-soft)] text-[var(--fos-text-3)]">
                <tr>
                  <th className="px-4 py-3">订单 / 学员</th>
                  <th className="px-4 py-3">收益来源</th>
                  <th className="px-4 py-3">分享码</th>
                  <th className="px-4 py-3">实付金额</th>
                  <th className="px-4 py-3">比例</th>
                  <th className="px-4 py-3">收益金额</th>
                  <th className="px-4 py-3">状态</th>
                </tr>
              </thead>
              <tbody>
                {ledgerItems.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center text-[var(--fos-text-4)]">
                      {loadingLedger ? '正在加载收益明细…' : '暂无收益明细记录'}
                    </td>
                  </tr>
                ) : ledgerItems.map((item) => {
                  const st = LEDGER_STATUS_STYLE[item.status] || { text: item.status, cls: 'border-zinc-500/30 text-zinc-300' }
                  return (
                    <tr key={item.id} className="border-b border-[var(--fos-border-soft)]/50">
                      <td className="px-4 py-3">
                        <div className="font-mono text-[11px] text-[var(--fos-text-1)]">{item.orderNoMasked}</div>
                        <div className="text-[11px] text-[var(--fos-text-4)]">{item.customerCode}</div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="text-[var(--fos-text-1)]">{REASON_LABELS[item.displayReasonCode] || item.displayReasonCode}</div>
                        <div className="text-[11px] text-[var(--fos-text-4)]">{new Date(item.createdAt).toLocaleString('zh-CN')}</div>
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] text-indigo-300">{item.codeUsedSnapshot || '-'}</td>
                      <td className="px-4 py-3 tabular-nums">¥{(item.basisFen / 100).toFixed(2)}</td>
                      <td className="px-4 py-3 tabular-nums">{(item.rateBps / 100).toFixed(1)}%</td>
                      <td className={`px-4 py-3 font-bold tabular-nums ${item.amountCny < 0 ? 'text-red-300' : 'text-emerald-300'}`}>
                        {item.amountCny >= 0 ? `+¥${item.amountCny.toFixed(2)}` : `-¥${Math.abs(item.amountCny).toFixed(2)}`}
                      </td>
                      <td className="px-4 py-3">
                        <span className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold ${st.cls}`}>
                          {st.text}
                        </span>
                        {item.unlockAt && item.status === 'FROZEN' ? (
                          <div className="mt-1 text-[10px] text-[var(--fos-text-4)]">
                            {new Date(item.unlockAt).toLocaleDateString('zh-CN')} 可提
                          </div>
                        ) : null}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          {ledgerHasMore ? (
            <div className="flex justify-center">
              <button type="button" disabled={loadingLedger} onClick={onLoadMoreLedger} className="fos-btn fos-btn-ghost fos-btn-sm">
                {loadingLedger ? '加载中…' : '加载更多收益'}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* View 3: T1 Sub-Dealers (only for signed enterprise partners) */}
      {view === 'subdealers' && enterpriseRecruitEligible ? (
        <div className="overflow-x-auto rounded-[16px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)]">
          <table className="w-full text-left text-[12px]">
            <thead className="border-b border-[var(--fos-border-soft)] text-[var(--fos-text-3)]">
              <tr>
                <th className="px-4 py-3">合作讲师编号</th>
                <th className="px-4 py-3">等级</th>
                <th className="px-4 py-3">状态</th>
                <th className="px-4 py-3">加入日期</th>
                <th className="px-4 py-3">直推付费学员</th>
                <th className="px-4 py-3 text-right">累计带来渠道津贴</th>
              </tr>
            </thead>
            <tbody>
              {subDealers.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-[var(--fos-text-4)]">
                    暂无绑定讲师，可在「班期与发码」底部生成 P 开头渠道邀请码发送给合作讲师
                  </td>
                </tr>
              ) : subDealers.map((sd) => (
                <tr key={sd.subDealerCode} className="border-b border-[var(--fos-border-soft)]/50">
                  <td className="px-4 py-3 font-mono text-[var(--fos-text-1)]">{sd.subDealerCode}</td>
                  <td className="px-4 py-3">{sd.level}</td>
                  <td className="px-4 py-3">
                    <span className={sd.status === 'active' ? 'text-emerald-300' : 'text-amber-300'}>
                      {sd.status === 'active' ? '正常' : sd.status === 'frozen' ? '已冻结' : '已停用'}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-[var(--fos-text-3)]">{new Date(sd.joinedAt).toLocaleDateString('zh-CN')}</td>
                  <td className="px-4 py-3 tabular-nums">{sd.directCustomers} 人</td>
                  <td className="px-4 py-3 text-right font-semibold tabular-nums text-emerald-300">
                    ¥{sd.l2CommissionCny.toFixed(2)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  )
}
