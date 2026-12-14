const LOCALE_PATH_PATTERN = /^\/(zh|en)(\/|$)/
const ADMIN_PAGE_PATH_PATTERN = /^\/(?:(?:zh|en)\/)?admin(?:\/|$)/

function resolveLocaleFromPath(pathname: string): string {
  const match = pathname.match(LOCALE_PATH_PATTERN)
  return match?.[1] ?? 'zh'
}

export function getPageLocale(): string {
  if (typeof window === 'undefined') return 'zh'
  return resolveLocaleFromPath(window.location.pathname)
}

function isOnAdminPage(): boolean {
  if (typeof window === 'undefined') return false
  return ADMIN_PAGE_PATH_PATTERN.test(window.location.pathname)
}

function resolveRequestPathname(input: RequestInfo | URL): string {
  if (typeof input === 'string') {
    if (input.startsWith('/')) return input
    try {
      return new URL(input).pathname
    } catch {
      return ''
    }
  }

  if (input instanceof URL) {
    return input.pathname
  }

  try {
    return new URL(input.url).pathname
  } catch {
    return ''
  }
}

function shouldInjectLocaleHeader(input: RequestInfo | URL): boolean {
  const pathname = resolveRequestPathname(input)
  return pathname === '/api' || pathname.startsWith('/api/')
}

export function mergeLocaleHeader(init?: RequestInit): RequestInit {
  const headers = new Headers(init?.headers)
  if (!headers.has('Accept-Language')) {
    headers.set('Accept-Language', getPageLocale())
  }
  if (isOnAdminPage() && !headers.has('X-Nori-Surface')) {
    headers.set('X-Nori-Surface', 'admin')
  }
  return { ...init, headers }
}

export const OPEN_PAYWALL_EVENT = 'nori:open-paywall'

export interface OpenPaywallDetail {
  path: string
  code?: string
  reasonCode?: string
  message?: string
  required?: number
  available?: number
}

export async function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const pathname = resolveRequestPathname(input)
  const headers = new Headers(init?.headers)
  const silentPaywall = headers.get('x-silent-paywall') === '1'
  const response = !shouldInjectLocaleHeader(input)
    ? await fetch(input, init)
    : await fetch(input, mergeLocaleHeader(init))

  if (
    typeof window !== 'undefined'
    && response.status === 402
    && !silentPaywall
    && !pathname.startsWith('/api/payments/')
    && !pathname.startsWith('/api/auth/')
  ) {
    void response
      .clone()
      .json()
      .then((body: Record<string, unknown> | null) => {
        const err = (body?.error && typeof body.error === 'object' ? body.error : {}) as Record<string, unknown>
        const details = (err.details && typeof err.details === 'object' ? err.details : body || {}) as Record<string, unknown>
        const detail: OpenPaywallDetail = {
          path: pathname,
          code: typeof err.code === 'string' ? err.code : typeof body?.code === 'string' ? body.code : 'INSUFFICIENT_BALANCE',
          reasonCode: typeof details.code === 'string' ? details.code : undefined,
          message: typeof err.message === 'string' ? err.message : typeof body?.message === 'string' ? body.message : '当前积分余额不足，请充值或升级会员继续生成。',
          required: typeof details.required === 'number' ? details.required : undefined,
          available: typeof details.available === 'number' ? details.available : undefined,
        }
        window.dispatchEvent(new CustomEvent<OpenPaywallDetail>(OPEN_PAYWALL_EVENT, { detail }))
      })
      .catch(() => {
        window.dispatchEvent(new CustomEvent<OpenPaywallDetail>(OPEN_PAYWALL_EVENT, {
          detail: { path: pathname, code: 'INSUFFICIENT_BALANCE', message: '当前积分余额不足，请充值或升级会员继续生成。' },
        }))
      })
  }

  return response
}
