import { describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { assertSafeExternalUrl, isPrivateOrReservedIp } from '@/lib/security/safe-fetch'
import { normalizeKey, withRetry } from '@/lib/storage/utils'
import { normalizeAnyError } from '@/lib/errors/normalize'
import { withStreamChunkTimeout } from '@/lib/llm/stream-timeout'
import { getClientIp } from '@/lib/rate-limit'
import { requiredPermissionsForApiPath } from '@/lib/account/permissions'

describe('Security & Stability Hardening (Wave 1)', () => {
  describe('SSRF URL & IP blocking', () => {
    it('blocks loopback, RFC1918, cloud metadata, and IPv4-mapped IPv6 addresses', () => {
      for (const ip of [
        '127.0.0.1',
        '127.0.0.42',
        '10.0.0.1',
        '172.16.0.1',
        '172.31.255.255',
        '192.168.1.10',
        '169.254.169.254',
        '0.0.0.0',
        '100.64.0.1',
        '::1',
        '::ffff:127.0.0.1',
        '::ffff:169.254.169.254',
        'fc00::1',
        'fe80::1',
      ]) {
        expect(isPrivateOrReservedIp(ip)).toBe(true)
      }
      expect(isPrivateOrReservedIp('8.8.8.8')).toBe(false)
      expect(isPrivateOrReservedIp('14.103.65.61')).toBe(false)
    })

    it('rejects localhost, private IPs, file:// protocol, and credentialed URLs', async () => {
      await expect(assertSafeExternalUrl('http://127.0.0.1:3010/admin/queues')).rejects.toThrow('BLOCKED_INTERNAL_IP')
      await expect(assertSafeExternalUrl('http://localhost:3000/api/health')).rejects.toThrow('BLOCKED_INTERNAL_HOST')
      await expect(assertSafeExternalUrl('http://169.254.169.254/latest/meta-data/')).rejects.toThrow('BLOCKED_INTERNAL_IP')
      await expect(assertSafeExternalUrl('file:///etc/passwd')).rejects.toThrow('UNSUPPORTED_URL_PROTOCOL')
      await expect(assertSafeExternalUrl('https://user:pass@8.8.8.8/v.mp4')).rejects.toThrow('URL_CREDENTIALS_NOT_ALLOWED')
      const safe = await assertSafeExternalUrl('https://14.103.65.61/video.mp4')
      expect(safe.hostname).toBe('14.103.65.61')
    })
  })

  describe('Storage key path traversal & smart retry', () => {
    it('rejects path traversal, backslashes, and control chars in normalizeKey', () => {
      expect(normalizeKey('/images/abc-123.png')).toBe('images/abc-123.png')
      expect(() => normalizeKey('../etc/passwd')).toThrow('INVALID_STORAGE_KEY')
      expect(() => normalizeKey('images/../../mp/releases/x.zip')).toThrow('INVALID_STORAGE_KEY')
      expect(() => normalizeKey('images\\..\\secret')).toThrow('INVALID_STORAGE_KEY')
      expect(() => normalizeKey('images/a\0.png')).toThrow('INVALID_STORAGE_KEY')
    })

    it('does not retry deterministic 4xx storage failures but retries 5xx', async () => {
      let calls403 = 0
      await expect(withRetry(async () => {
        calls403 += 1
        throw new Error('TOS_PUT_FAILED: 403 Forbidden')
      }, 3, 1)).rejects.toThrow('403')
      expect(calls403).toBe(1)

      let calls502 = 0
      const ok = await withRetry(async () => {
        calls502 += 1
        if (calls502 < 2) throw new Error('TOS_PUT_FAILED: 502 Bad Gateway')
        return 'ok'
      }, 3, 1)
      expect(ok).toBe('ok')
      expect(calls502).toBe(2)
    })
  })

  describe('Error sanitization & provider 5xx classification', () => {
    it('sanitizes PrismaClientUnknownRequestError in API context instead of leaking SQL or returning INVALID_PARAMS', () => {
      const err = new Error('Invalid `prisma.canvasNode.findMany()` invocation:\nConnectorError(MysqlError { code: 1038, message: "Out of sort memory" })')
      err.name = 'PrismaClientUnknownRequestError'
      const normalized = normalizeAnyError(err, { context: 'api' })
      expect(normalized.code).toBe('INTERNAL_ERROR')
      expect(normalized.message).not.toContain('prisma')
      expect(normalized.message).not.toContain('MysqlError')
      expect(normalized.message).not.toContain('1038')
    })

    it('classifies KUAIZI_HTTP_ERROR(502) as retryable EXTERNAL_ERROR', () => {
      const normalized = normalizeAnyError(new Error('KUAIZI_HTTP_ERROR(502): upstream unavailable'))
      expect(normalized.code).toBe('EXTERNAL_ERROR')
      expect(normalized.retryable).toBe(true)
    })
  })

  describe('Stream chunk timeout timer cleanup', () => {
    it('clears the timer on every yielded chunk without leaking active timers', async () => {
      const clearSpy = vi.spyOn(globalThis, 'clearTimeout')
      async function* chunks() {
        yield 'a'
        yield 'b'
        yield 'c'
      }
      const received: string[] = []
      for await (const chunk of withStreamChunkTimeout(chunks(), 60_000)) {
        received.push(chunk)
      }
      expect(received).toEqual(['a', 'b', 'c'])
      // 3 yielded chunks + 1 final done iteration = 4 cleared timers
      expect(clearSpy).toHaveBeenCalledTimes(4)
      clearSpy.mockRestore()
    })
  })

  describe('Rate-limit client IP extraction & admin permissions', () => {
    it('prefers x-real-ip over spoofed x-forwarded-for and uses rightmost XFF hop on fallback', () => {
      const reqWithReal = new NextRequest('https://example.com/api/auth/callback', {
        headers: {
          'x-forwarded-for': '1.2.3.4, 5.6.7.8',
          'x-real-ip': '203.0.113.9',
        },
      })
      expect(getClientIp(reqWithReal)).toBe('203.0.113.9')

      const reqXffOnly = new NextRequest('https://example.com/api/auth/callback', {
        headers: {
          'x-forwarded-for': '1.2.3.4, 203.0.113.10',
        },
      })
      expect(getClientIp(reqXffOnly)).toBe('203.0.113.10')
    })

    it('requires admin permission for /api/admin/download-logs', () => {
      expect(requiredPermissionsForApiPath('/api/admin/download-logs', 'GET')).toEqual(['admin'])
    })
  })
})
