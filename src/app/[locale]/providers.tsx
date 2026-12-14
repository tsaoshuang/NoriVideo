'use client'

import { usePathname } from "next/navigation"
import { SessionProvider } from "next-auth/react"
import { ToastProvider } from "@/contexts/ToastContext"
import { QueryProvider } from "@/components/providers/QueryProvider"
import { OldBrowserNotice } from "@/components/OldBrowserNotice"
import { GlobalPaywallModal } from "@/components/billing/GlobalPaywallModal"
import { PersonalAccessGateModal } from "@/components/billing/PersonalAccessGateModal"
import { ReferralCaptureBootstrap } from "@/components/distribution/ReferralCaptureBootstrap"
import type { AppSurface } from "@/lib/app-surface"
import "@/lib/web-crypto-compat"

export function Providers({
  children,
  appSurface = 'combined',
}: {
  children: React.ReactNode
  appSurface?: AppSurface
}) {
  const pathname = usePathname()
  const isAdminSurface = appSurface === 'admin'
  const isAuthPage = Boolean(pathname?.includes('/auth/') || pathname?.includes('/admin/signin'))
  return (
    <SessionProvider
      basePath={isAdminSurface ? '/api/admin-auth' : '/api/auth'}
      // Account roles are managed from another authenticated surface. Refresh
      // the session when a staff member returns to this tab, and periodically
      // while it stays open, so role changes cannot leave permission buttons
      // stuck on the previous role until a manual reload.
      refetchOnWindowFocus={!isAuthPage}
      refetchInterval={isAuthPage ? 0 : 300}
    >
      <QueryProvider>
        <ToastProvider>
          {children}
          {!isAdminSurface ? (
            <>
              <ReferralCaptureBootstrap />
              <PersonalAccessGateModal />
              <GlobalPaywallModal />
            </>
          ) : null}
          <OldBrowserNotice />
        </ToastProvider>
      </QueryProvider>
    </SessionProvider>
  )
}
