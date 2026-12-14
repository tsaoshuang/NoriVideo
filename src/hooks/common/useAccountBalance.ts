'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useSession } from 'next-auth/react'
import { normalizeAccountPointCredit } from '@/lib/account/credits'
import { apiFetch } from '@/lib/api-fetch'
import { subscribeBalanceChanges } from '@/lib/billing/client'
import type { PointMode } from '@/lib/billing/point-mode'
import { useVisiblePolling } from '@/hooks/common/useVisiblePolling'
import { resolveBillingPrincipals } from '@/lib/account/billing-identity'

export type DailyBalanceUsage = {
  /** null 表示该账号未设置每日上限 */
  limitPoints: number | null
  usedPoints: number
  remainingPoints: number | null
  exceeded: boolean
  resetsAt: string | null
}

function readFiniteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const numeric = Number(value)
  return Number.isFinite(numeric) ? numeric : null
}

export function normalizeDailyBalanceUsage(payload: {
  dailyLimitPoints?: unknown
  dailyUsedPoints?: unknown
  dailyRemainingPoints?: unknown
  dailyLimitExceeded?: unknown
  dailyLimitResetsAt?: unknown
}): DailyBalanceUsage | null {
  const rawLimit = readFiniteNumber(payload.dailyLimitPoints)
  const limitPoints = rawLimit !== null && rawLimit >= 0 ? rawLimit : null
  const usedPoints = readFiniteNumber(payload.dailyUsedPoints)
  if (usedPoints === null && limitPoints === null) return null
  return {
    limitPoints,
    usedPoints: usedPoints ?? 0,
    remainingPoints: limitPoints === null ? null : readFiniteNumber(payload.dailyRemainingPoints),
    exceeded: limitPoints !== null && (limitPoints === 0 || payload.dailyLimitExceeded === true),
    resetsAt: typeof payload.dailyLimitResetsAt === 'string' ? payload.dailyLimitResetsAt : null,
  }
}

export function useAccountBalance() {
  const { data: session } = useSession()
  const principals = session?.user?.id ? resolveBillingPrincipals(session.user) : null
  const identityKey = principals ? `${principals.actorUserId}:${principals.walletUserId}` : ''
  const currentIdentityRef = useRef(identityKey)
  currentIdentityRef.current = identityKey
  const [snapshotIdentity, setSnapshotIdentity] = useState('')
  const [livePoints, setLivePoints] = useState<number | null>(null)
  const [generationAllowed, setGenerationAllowed] = useState<boolean | null>(null)
  const [dailyUsage, setDailyUsage] = useState<DailyBalanceUsage | null>(null)
  const [credit, setCredit] = useState<{ isMember: boolean; pointMode: PointMode | null; creditAvailable: boolean } | null>(null)
  const [liveInviteIssuerEnabled, setLiveInviteIssuerEnabled] = useState<boolean | null>(null)
  const requestSequenceRef = useRef(0)
  const appliedSequenceRef = useRef(0)
  const requestEpochRef = useRef(0)

  const refreshBalance = useCallback(async () => {
    if (!session?.user?.id) return
    const sequence = ++requestSequenceRef.current
    const epoch = requestEpochRef.current
    try {
      const response = await apiFetch('/api/user/balance', { cache: 'no-store' })
      if (!response.ok) return
      const payload = await response.json() as {
        balancePoints?: unknown
        generationAllowed?: unknown
        isMember?: unknown
        pointMode?: unknown
        creditAvailable?: unknown
        dailyLimitPoints?: unknown
        dailyUsedPoints?: unknown
        dailyRemainingPoints?: unknown
        dailyLimitExceeded?: unknown
        dailyLimitResetsAt?: unknown
        inviteIssuerEnabled?: unknown
      }
      // Compare completed responses, not started requests: on a slow link,
      // polling can start another read before the previous read finishes.
      // Rejecting every such response would leave the gate loading forever.
      if (sequence < appliedSequenceRef.current || epoch !== requestEpochRef.current || currentIdentityRef.current !== identityKey) return
      appliedSequenceRef.current = sequence
      const value = Number(payload.balancePoints)
      if (Number.isFinite(value)) setLivePoints(value)
      if (typeof payload.generationAllowed === 'boolean') setGenerationAllowed(payload.generationAllowed)
      setCredit({
        isMember: payload.isMember === true,
        pointMode: payload.pointMode === 'allocated' ? 'allocated' : payload.pointMode === 'unlimited' ? 'unlimited' : null,
        creditAvailable: payload.creditAvailable === true,
      })
      setDailyUsage(normalizeDailyBalanceUsage(payload))
      if (typeof payload.inviteIssuerEnabled === 'boolean') {
        setLiveInviteIssuerEnabled(payload.inviteIssuerEnabled)
      }
      setSnapshotIdentity(identityKey)
    } catch {
      // Keep the last visible value during a transient network failure.
    }
  }, [identityKey, session?.user?.id])

  useEffect(() => {
    setLivePoints(null)
    setGenerationAllowed(null)
    setDailyUsage(null)
    setCredit(null)
    setLiveInviteIssuerEnabled(null)
    setSnapshotIdentity('')
    if (!identityKey) {
      return
    }
    void refreshBalance()
    // Different ports/devices cannot receive a browser BroadcastChannel.
    // Re-read the authoritative gate periodically while visible, plus on focus.
    const refresh = () => void refreshBalance()
    const unsubscribe = subscribeBalanceChanges(refresh)
    window.addEventListener('focus', refresh)
    const onVisible = () => { if (document.visibilityState === 'visible') refresh() }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      unsubscribe()
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', onVisible)
      requestEpochRef.current += 1
    }
  }, [identityKey, refreshBalance])

  useVisiblePolling(identityKey ? refreshBalance : () => {}, identityKey ? 20_000 : null)

  const ready = snapshotIdentity === identityKey && Boolean(identityKey)
  const currentDailyUsage = ready ? dailyUsage : null
  const points = (ready ? livePoints : null) ?? normalizeAccountPointCredit(session?.user?.pointCredits)
  const isMember = (ready ? credit?.isMember : undefined) ?? principals?.isMember ?? false
  const pointMode = ready ? credit?.pointMode ?? null : null
  const creditAvailable = ready ? credit?.creditAvailable ?? null : null
  const inviteIssuerEnabled = (ready && liveInviteIssuerEnabled !== null)
    ? liveInviteIssuerEnabled
    : Boolean(session?.user?.inviteIssuerEnabled)
  return {
    points,
    isMember,
    pointMode,
    creditAvailable,
    inviteIssuerEnabled,
    loading: !ready,
    // An unlimited member's own balance is often 0 while the server still
    // allows generation, so only the server-side flag authorizes here.
    generationAllowed: ready && generationAllowed === true && !currentDailyUsage?.exceeded,
    generationDisabledReason: !ready ? '正在核对可用积分与每日额度'
      : currentDailyUsage?.limitPoints === 0
      ? '管理账号已禁止生成（每日上限 0）'
      : currentDailyUsage?.exceeded ? '今日生成额度已用尽，请联系管理账号调整上限'
      : credit?.creditAvailable === false
        ? isMember && pointMode === 'unlimited' ? '管理账号积分不足，请联系管理账号充值'
          : isMember && pointMode === 'allocated' ? '积分已用完，请联系管理账号分配积分'
          : '积分不足，无法生成'
        : null,
    generationDisabledLabel: !ready ? '核对额度中' : currentDailyUsage?.limitPoints === 0 ? '禁止生成' : currentDailyUsage?.exceeded ? '额度用尽' : '积分不足',
    dailyUsage: currentDailyUsage,
    refreshBalance,
  }
}
