import dns from 'node:dns/promises'
import net from 'node:net'

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata',
])

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((part) => Number.parseInt(part, 10))
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) {
    return true
  }
  const [a, b] = parts
  if (a === 0) return true // 0.0.0.0/8
  if (a === 10) return true // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true // 172.16.0.0/12
  if (a === 192 && b === 168) return true // 192.168.0.0/16
  if (a === 192 && b === 0 && parts[2] === 0) return true // 192.0.0.0/24
  if (a === 192 && b === 0 && parts[2] === 2) return true // TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return true // benchmark
  if (a >= 224) return true // multicast & reserved
  return false
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '')
  const zoneIdx = ip.indexOf('%')
  const clean = zoneIdx >= 0 ? ip.slice(0, zoneIdx) : ip
  const family = net.isIP(clean)
  if (family === 4) return isPrivateOrReservedIpv4(clean)
  if (family === 6) {
    if (clean === '::' || clean === '::1') return true
    if (clean.startsWith('::ffff:')) {
      const mapped = clean.slice('::ffff:'.length)
      if (net.isIP(mapped) === 4) return isPrivateOrReservedIpv4(mapped)
      const hexParts = mapped.split(':')
      if (hexParts.length === 2) {
        const hi = Number.parseInt(hexParts[0], 16)
        const lo = Number.parseInt(hexParts[1], 16)
        if (Number.isFinite(hi) && Number.isFinite(lo)) {
          return isPrivateOrReservedIpv4(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`)
        }
      }
      return true
    }
    const firstHextet = Number.parseInt(clean.split(':')[0] || '0', 16)
    if (!Number.isFinite(firstHextet)) return true
    if ((firstHextet & 0xfe00) === 0xfc00) return true // fc00::/7 ULA
    if ((firstHextet & 0xffc0) === 0xfe80) return true // fe80::/10 link-local
    if ((firstHextet & 0xff00) === 0xff00) return true // ff00::/8 multicast
    return false
  }
  return true
}

export async function assertSafeExternalUrl(rawUrl: string): Promise<URL> {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new Error('INVALID_EXTERNAL_URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('UNSUPPORTED_URL_PROTOCOL')
  }
  if (parsed.username || parsed.password) {
    throw new Error('URL_CREDENTIALS_NOT_ALLOWED')
  }
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (!hostname || BLOCKED_HOSTNAMES.has(hostname) || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    throw new Error('BLOCKED_INTERNAL_HOST')
  }
  if (net.isIP(hostname)) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new Error('BLOCKED_INTERNAL_IP')
    }
    return parsed
  }
  const records = await dns.lookup(hostname, { all: true, verbatim: true })
  if (!records.length || records.some((entry) => isPrivateOrReservedIp(entry.address))) {
    throw new Error('BLOCKED_INTERNAL_IP')
  }
  return parsed
}

export function combineAbortSignals(signal: AbortSignal | null | undefined, timeoutMs: number): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  if (!signal) return timeoutSignal
  return AbortSignal.any([signal, timeoutSignal])
}

export async function safeFetch(
  rawUrl: string,
  init: RequestInit & { timeoutMs?: number; maxRedirects?: number } = {},
): Promise<Response> {
  const { timeoutMs = 60_000, maxRedirects = 3, signal, ...fetchInit } = init
  let currentUrl = (await assertSafeExternalUrl(rawUrl)).toString()
  const combinedSignal = combineAbortSignals(signal, timeoutMs)

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const response = await fetch(currentUrl, {
      ...fetchInit,
      redirect: 'manual',
      signal: combinedSignal,
    })
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      if (!location || hop === maxRedirects) {
        return response
      }
      await response.body?.cancel().catch(() => {})
      const nextUrl = new URL(location, currentUrl).toString()
      currentUrl = (await assertSafeExternalUrl(nextUrl)).toString()
      continue
    }
    return response
  }
  throw new Error('TOO_MANY_REDIRECTS')
}
