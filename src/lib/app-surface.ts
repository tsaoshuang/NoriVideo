export const APP_SURFACES = ['combined', 'workspace', 'admin'] as const

export type AppSurface = (typeof APP_SURFACES)[number]

export const SURFACE_LOGIN_ERRORS = {
  adminRequired: 'AdminSurfaceRequired',
  workspaceRequired: 'WorkspaceSurfaceRequired',
} as const

export type SurfaceLoginError = (typeof SURFACE_LOGIN_ERRORS)[keyof typeof SURFACE_LOGIN_ERRORS]

type RequestSurfaceHeaders = {
  host?: string | null
  forwardedHost?: string | null
  forwardedPort?: string | null
  urlPort?: string | null
}

export function resolveAppSurface(value: unknown = process.env.NORI_APP_SURFACE): AppSurface {
  if (value === 'workspace' || value === 'admin') return value
  return 'combined'
}

function portFromHost(value: string | null | undefined): string {
  const host = value?.split(',')[0]?.trim() || ''
  if (!host) return ''
  try {
    return new URL(`http://${host}`).port
  } catch {
    return ''
  }
}

/** Middleware environment variables are compiled into the Next.js bundle.
 * Resolve the deployed surface from the incoming port so one immutable image
 * can safely serve both the workspace and the dedicated Admin container. */
export function resolveRequestSurface(
  headers: RequestSurfaceHeaders,
  adminPort = '8080',
): 'workspace' | 'admin' {
  const normalizedAdminPort = adminPort.trim()
  // Standard HTTP/HTTPS ports (80/443) are shared with the public workspace surface,
  // so port matching alone must never classify public HTTPS traffic as the admin surface.
  if (!normalizedAdminPort || normalizedAdminPort === '80' || normalizedAdminPort === '443') {
    return 'workspace'
  }
  const ports = [
    portFromHost(headers.forwardedHost),
    portFromHost(headers.host),
    headers.forwardedPort?.split(',')[0]?.trim() || '',
    headers.urlPort?.trim() || '',
  ]
  return ports.includes(normalizedAdminPort) ? 'admin' : 'workspace'
}

export function stripSupportedLocale(pathname: string): { locale: 'zh' | 'en'; pathname: string } {
  const match = pathname.match(/^\/(zh|en)(?=\/|$)/)
  const locale = match?.[1] === 'en' ? 'en' : 'zh'
  const withoutLocale = match ? pathname.slice(match[0].length) : pathname
  return {
    locale,
    pathname: withoutLocale.startsWith('/') ? withoutLocale : `/${withoutLocale}`,
  }
}

export function isPlatformAdminPage(pathname: string): boolean {
  const route = stripSupportedLocale(pathname).pathname
  return route === '/admin' || route.startsWith('/admin/')
}

export function isApiPath(pathname: string): boolean {
  return pathname === '/api' || pathname.startsWith('/api/')
}

export function isAllowedAdminSurfaceApi(pathname: string): boolean {
  return pathname === '/api/auth'
    || pathname.startsWith('/api/auth/')
    || pathname === '/api/admin-auth'
    || pathname.startsWith('/api/admin-auth/')
    || pathname === '/api/admin'
    || pathname.startsWith('/api/admin/')
    || pathname === '/api/user/storage-config'
    || pathname.startsWith('/api/user/storage-config/')
}

export function isRoleAllowedOnSurface(role: string, surface: AppSurface): boolean {
  if (surface === 'admin') return role === 'super_admin'
  if (surface === 'workspace') return role !== 'super_admin'
  return true
}

export function surfaceLoginError(role: string): SurfaceLoginError {
  return role === 'super_admin'
    ? SURFACE_LOGIN_ERRORS.adminRequired
    : SURFACE_LOGIN_ERRORS.workspaceRequired
}

export function authCookieNamespace(surface: AppSurface): string {
  if (surface === 'admin') return 'nori-admin'
  if (surface === 'workspace') return 'nori-workspace'
  return 'nori'
}

export const DEFAULT_NON_UPLOAD_API_MAX_BODY_BYTES = 16 * 1024 * 1024

const LARGE_UPLOAD_API_PATTERNS: ReadonlyArray<RegExp> = [
  /^\/api\/frameos\/materials(?:\/|$)/,
  /^\/api\/video-repaint\/understand(?:\/|$)/,
  /^\/api\/projects(?:\/|$)/,
  /^\/api\/asset-hub\/(?:upload-image|voices\/upload|character-voice)(?:\/|$)/,
  /^\/api\/novel-promotion\/[^/]+\/(?:upload-asset-image|character-voice)(?:\/|$)/,
  /^\/api\/feedback\/upload(?:\/|$)/,
  /^\/api\/admin\/mp\/uploads(?:\/|$)/,
  /^\/api\/admin\/payments\/support-qr(?:\/|$)/,
  /^\/api\/interactive\/[^/]+\/assets(?:\/|$)/,
]

export function isLargeUploadApiPath(pathname: string): boolean {
  if (!isApiPath(pathname)) return false
  if (pathname.includes('/upload')) return true
  return LARGE_UPLOAD_API_PATTERNS.some((pattern) => pattern.test(pathname))
}

function parseSafeOriginUrl(raw: string | null | undefined): URL | null {
  const trimmed = raw?.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (parsed.username || parsed.password || !parsed.hostname) return null
    return parsed
  } catch {
    return null
  }
}

function parseValidHostHeader(raw: string | null | undefined): { hostname: string; port: string } | null {
  const candidate = raw?.split(',')[0]?.trim() || ''
  if (!candidate || /[\s@/\\?#\u0000-\u001f]/.test(candidate)) return null
  try {
    const parsed = new URL(`http://${candidate}`)
    if (
      parsed.username
      || parsed.password
      || parsed.pathname !== '/'
      || parsed.search
      || parsed.hash
      || !parsed.hostname
    ) {
      return null
    }
    return { hostname: parsed.hostname.toLowerCase(), port: parsed.port }
  } catch {
    return null
  }
}

function normalizeSafeRedirectPathname(pathname: string, fallback: string): string {
  const candidate = pathname.trim()
  if (!candidate.startsWith('/') || candidate.startsWith('//') || /[\r\n\\]/.test(candidate)) {
    return fallback
  }
  return candidate
}

function collectTrustedHostnames(input: {
  requestUrl: string
  env?: NodeJS.ProcessEnv
}): Set<string> {
  const env = input.env ?? process.env
  const trusted = new Set<string>()
  const envUrls = [
    env.PUBLIC_ADMIN_URL,
    env.PUBLIC_APP_URL,
    env.NEXTAUTH_URL,
    env.NEXT_PUBLIC_APP_URL,
  ]
  for (const rawUrl of envUrls) {
    const parsed = parseSafeOriginUrl(rawUrl)
    if (parsed) trusted.add(parsed.hostname.toLowerCase())
  }

  const extraHosts = (env.ALLOWED_REDIRECT_HOSTS || '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean)
  for (const host of extraHosts) {
    const parsed = parseValidHostHeader(host)
    if (parsed) trusted.add(parsed.hostname)
  }

  // Only allow local loopback fallback in non-production environments; never trust
  // an unvalidated incoming request Host/URL in production.
  if (env.NODE_ENV !== 'production') {
    trusted.add('localhost')
    trusted.add('127.0.0.1')
    if (trusted.size === 2) {
      const requestParsed = parseSafeOriginUrl(input.requestUrl)
      if (requestParsed && /^(?:localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+)$/.test(requestParsed.hostname)) {
        trusted.add(requestParsed.hostname.toLowerCase())
      }
    }
  }

  return trusted
}

export function buildSafePlatformAdminUrl(input: {
  requestUrl: string
  requestPathname: string
  hostHeader?: string | null
  forwardedHostHeader?: string | null
  forwardedProtoHeader?: string | null
  targetPathname?: string
  env?: NodeJS.ProcessEnv
}): URL {
  const env = input.env ?? process.env
  const { locale } = stripSupportedLocale(input.requestPathname)
  const safePath = normalizeSafeRedirectPathname(
    input.targetPathname || `/${locale}/admin/signin`,
    `/${locale}/admin/signin`,
  )

  // Authoritative deployment config takes precedence so redirects never rely on untrusted Host headers.
  const configuredAdmin = parseSafeOriginUrl(env.PUBLIC_ADMIN_URL)
  if (configuredAdmin) {
    const target = new URL(configuredAdmin.origin)
    target.pathname = safePath
    target.search = ''
    target.hash = ''
    return target
  }

  const trustedHostnames = collectTrustedHostnames({ requestUrl: input.requestUrl, env })
  const forwardedProto = input.forwardedProtoHeader?.split(',')[0]?.trim().toLowerCase()
  const adminPort = (env.ADMIN_PUBLIC_PORT || '8080').trim() || '8080'

  const candidate = parseValidHostHeader(input.forwardedHostHeader) || parseValidHostHeader(input.hostHeader)
  let target: URL
  if (candidate && trustedHostnames.has(candidate.hostname)) {
    const fallbackUrl = parseSafeOriginUrl(input.requestUrl)
    const protocol = forwardedProto === 'https'
      ? 'https'
      : forwardedProto === 'http'
        ? 'http'
        : fallbackUrl?.protocol === 'https:'
          ? 'https'
          : 'http'
    target = new URL(`${protocol}://${candidate.hostname}`)
  } else {
    const fallbackOrigin =
      parseSafeOriginUrl(env.NEXTAUTH_URL)
      || parseSafeOriginUrl(env.PUBLIC_APP_URL)
      || parseSafeOriginUrl(input.requestUrl)
      || new URL('http://localhost')
    target = new URL(fallbackOrigin.origin)
  }

  target.port = adminPort
  target.pathname = safePath
  target.search = ''
  target.hash = ''
  return target
}

export function buildSafeWorkspaceRedirectUrl(input: {
  requestUrl: string
  targetPathname: string
  env?: NodeJS.ProcessEnv
}): URL {
  const env = input.env ?? process.env
  const safePath = normalizeSafeRedirectPathname(input.targetPathname, '/zh')
  const trustedHostnames = collectTrustedHostnames({ requestUrl: input.requestUrl, env })
  const reqUrl = parseSafeOriginUrl(input.requestUrl)
  if (reqUrl && trustedHostnames.has(reqUrl.hostname.toLowerCase())) {
    const target = new URL(reqUrl.origin)
    target.pathname = safePath
    target.search = ''
    target.hash = ''
    return target
  }
  const fallback =
    parseSafeOriginUrl(env.PUBLIC_APP_URL)
    || parseSafeOriginUrl(env.NEXTAUTH_URL)
    || new URL('http://localhost:3000')
  const target = new URL(fallback.origin)
  target.pathname = safePath
  target.search = ''
  target.hash = ''
  return target
}

/**
 * Restricts NextAuth redirect callbacks to relative paths, the active baseUrl origin,
 * or explicitly trusted deployment hostnames so untrusted query/Host values cannot open-redirect.
 */
export function buildSafeAuthRedirectUrl(input: {
  url: string
  baseUrl: string
  env?: NodeJS.ProcessEnv
}): string {
  const env = input.env ?? process.env
  const baseParsed = parseSafeOriginUrl(input.baseUrl)
  const safeBase = baseParsed ? baseParsed.origin : 'http://localhost:3000'
  const raw = (input.url || '').trim()
  if (!raw || /[\r\n\\]/.test(raw)) return safeBase
  if (raw.startsWith('/')) {
    if (raw.startsWith('//')) return safeBase
    return `${safeBase}${raw}`
  }
  const parsedTarget = parseSafeOriginUrl(raw)
  if (!parsedTarget) return safeBase
  if (baseParsed && parsedTarget.origin === baseParsed.origin) {
    return parsedTarget.toString()
  }
  const trustedHostnames = collectTrustedHostnames({ requestUrl: safeBase, env })
  if (trustedHostnames.has(parsedTarget.hostname.toLowerCase())) {
    return parsedTarget.toString()
  }
  return safeBase
}
