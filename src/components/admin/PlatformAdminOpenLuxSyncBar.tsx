'use client'

import { useState } from 'react'
import { AppIcon } from '@/components/ui/icons'
import {
  formatDate,
  type OpenLuxPricingSnapshotView,
} from '@/components/admin/platform-admin-services'

const QUICK_MULTIPLIERS = [
  { value: 1, label: '1.0x 平价' },
  { value: 1.2, label: '1.2x' },
  { value: 1.5, label: '1.5x' },
  { value: 2, label: '2.0x' },
] as const

export function PlatformAdminOpenLuxSyncBar(props: {
  snapshot: OpenLuxPricingSnapshotView | null
  syncing: boolean
  activeTabLabel: string
  showBatchMultiplier: boolean
  onSync: () => void
  onApplyBatchMultiplier: (multiplier: number, scope: 'tab' | 'all') => void
}) {
  const { snapshot, syncing, activeTabLabel, showBatchMultiplier, onSync, onApplyBatchMultiplier } = props
  const [batchValue, setBatchValue] = useState('1.0')
  const parsedBatch = Number.parseFloat(batchValue)
  const validBatch = Number.isFinite(parsedBatch) && parsedBatch >= 1 && parsedBatch <= 10
    ? Math.round(parsedBatch * 100) / 100
    : null

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 bg-white/[0.02] px-5 py-3">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-400/30 bg-sky-500/10 px-2.5 py-1 font-medium text-sky-200">
          <AppIcon name="refresh" className={`h-3 w-3 ${syncing ? 'animate-spin' : ''}`} />
          OpenLux 实时报价
        </span>
        {snapshot ? (
          <>
            <span className="text-white/80">
              同步于 <strong>{formatDate(snapshot.syncedAt)}</strong>
            </span>
            <span className="text-white/50">·</span>
            <span className="text-white/80">
              汇率 <strong>¥{snapshot.usdExchangeRate.toFixed(4)}</strong>
            </span>
            <span className="text-white/50">·</span>
            <span className="rounded bg-white/10 px-1.5 py-0.5 text-[11px] text-white/80">
              {snapshot.strategy === 'manual' ? '手动指定分组' : '价格优先 · 自动最低组'}
            </span>
            {snapshot.summary.delistedCount > 0 ? (
              <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-[11px] font-medium text-rose-200">
                🔴 {snapshot.summary.delistedCount} 个模型已下架
              </span>
            ) : null}
            {snapshot.summary.warningCount > 0 ? (
              <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[11px] text-amber-200">
                🟡 {snapshot.summary.warningCount} 个按 Token 生图预警
              </span>
            ) : null}
            {snapshot.lastSyncError ? (
              <span className="text-[11px] text-amber-300" title={snapshot.lastSyncError}>
                （上次刷新失败，已沿用有效缓存）
              </span>
            ) : null}
          </>
        ) : (
          <span className="text-white/60">尚未同步今日报价（当前使用兜底静态表）</span>
        )}
        <button
          type="button"
          className="fos-btn fos-btn-ghost fos-btn-sm"
          disabled={syncing}
          onClick={onSync}
        >
          <AppIcon name={syncing ? 'loader' : 'refresh'} className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
          {syncing ? '同步中…' : '立即同步今日报价'}
        </button>
      </div>

      {showBatchMultiplier ? (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-white/60">批量设倍率：</span>
          {QUICK_MULTIPLIERS.map((preset) => (
            <button
              key={preset.value}
              type="button"
              className="rounded-md border border-white/15 bg-white/[0.04] px-2 py-1 text-[11px] text-white/85 transition hover:border-sky-400/50 hover:bg-sky-500/15"
              onClick={() => {
                setBatchValue(preset.value.toFixed(1))
                onApplyBatchMultiplier(preset.value, 'tab')
              }}
              title={`将当前「${activeTabLabel}」分类全部路由一键设为 ${preset.label}`}
            >
              {preset.label}
            </button>
          ))}
          <input
            type="number"
            aria-label="自定义批量倍率"
            min={1}
            max={10}
            step={0.1}
            className="fos-input nori-admin-input-dense w-[66px]"
            value={batchValue}
            onChange={(e) => setBatchValue(e.target.value)}
          />
          <button
            type="button"
            className="fos-btn fos-btn-ghost fos-btn-sm"
            disabled={validBatch === null}
            onClick={() => validBatch !== null && onApplyBatchMultiplier(validBatch, 'tab')}
          >
            仅{activeTabLabel}
          </button>
          <button
            type="button"
            className="fos-btn fos-btn-ghost fos-btn-sm"
            disabled={validBatch === null}
            onClick={() => validBatch !== null && onApplyBatchMultiplier(validBatch, 'all')}
            title="将全站所有模态路由统一切换为该倍率模式"
          >
            全站统一
          </button>
        </div>
      ) : null}
    </div>
  )
}
