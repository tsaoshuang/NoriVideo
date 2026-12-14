/**
 * 🛡️ IP 级别速率限制工具
 *
 * 基于 Redis 滑动窗口实现，适用于登录/注册等敏感接口。
 * 每个 (action, ip) 维度独立计数。超出阈值返回重试等待秒数。
 */

import { logWarn } from '@/lib/logging/core'
import { redis } from '@/lib/redis'
import { NextRequest } from 'next/server'

// ============================================================
// 进程内降级滑动窗口（Redis 故障时兜底防暴力破解，且有界防 OOM）
// ============================================================

const MEMORY_FALLBACK_MAX_KEYS = 5_000
const REDIS_WARN_THROTTLE_MS = 30_000
const MISSING_IP_WARN_THROTTLE_MS = 60_000

const memoryFallbackBuckets = new Map<string, { timestamps: number[]; expiresAt: number }>()
let lastRedisFailureWarnAt = 0
let redisFailureCountSinceWarn = 0
let lastMissingIpWarnAt = 0
let missingIpCountSinceWarn = 0

function evictExpiredMemoryBuckets(now: number): void {
    for (const [bucketKey, bucket] of memoryFallbackBuckets.entries()) {
        if (bucket.expiresAt <= now) {
            memoryFallbackBuckets.delete(bucketKey)
        }
    }
    while (memoryFallbackBuckets.size >= MEMORY_FALLBACK_MAX_KEYS) {
        const oldestKey = memoryFallbackBuckets.keys().next().value
        if (!oldestKey) break
        memoryFallbackBuckets.delete(oldestKey)
    }
}

function checkMemoryFallbackRateLimit(
    key: string,
    now: number,
    config: RateLimitConfig,
): RateLimitResult {
    const windowMs = config.windowSeconds * 1000
    const existing = memoryFallbackBuckets.get(key)
    const active = existing
        ? existing.timestamps.filter((ts) => ts > now - windowMs)
        : []

    if (active.length < config.maxRequests) {
        if (!existing && memoryFallbackBuckets.size >= MEMORY_FALLBACK_MAX_KEYS) {
            evictExpiredMemoryBuckets(now)
        }
        active.push(now)
        memoryFallbackBuckets.set(key, { timestamps: active, expiresAt: now + windowMs + 10_000 })
        return {
            limited: false,
            remaining: config.maxRequests - active.length,
            retryAfterSeconds: 0,
        }
    }

    memoryFallbackBuckets.set(key, { timestamps: active, expiresAt: now + windowMs + 10_000 })
    const oldest = active[0] ?? now
    const retryAfterMs = Math.max(0, oldest + windowMs - now)
    return {
        limited: true,
        remaining: 0,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
    }
}

export function resetRateLimitFallbackStateForTests(): void {
    memoryFallbackBuckets.clear()
    lastRedisFailureWarnAt = 0
    redisFailureCountSinceWarn = 0
    lastMissingIpWarnAt = 0
    missingIpCountSinceWarn = 0
}

// ============================================================
// 类型
// ============================================================

export interface RateLimitConfig {
    /** 限流窗口时长（秒） */
    windowSeconds: number
    /** 窗口内最大请求数 */
    maxRequests: number
}

export interface RateLimitResult {
    /** 是否被限流 */
    limited: boolean
    /** 剩余可用次数 */
    remaining: number
    /** 限流重置时间（秒数，仅 limited=true 时有意义） */
    retryAfterSeconds: number
}

// ============================================================
// 预设配置
// ============================================================

/** 登录：60 秒内最多 5 次 */
export const AUTH_LOGIN_LIMIT: RateLimitConfig = {
    windowSeconds: 60,
    maxRequests: 5,
}

/** 注册：60 秒内最多 3 次 */
export const AUTH_REGISTER_LIMIT: RateLimitConfig = {
    windowSeconds: 60,
    maxRequests: 3,
}

// ============================================================
// 核心逻辑
// ============================================================

/**
 * 检查并递增速率限制计数器。
 *
 * @param action  限流动作名（如 "auth:login"），会拼入 Redis key
 * @param ip      客户端 IP
 * @param config  限流配置
 */
export async function checkRateLimit(
    action: string,
    ip: string,
    config: RateLimitConfig,
): Promise<RateLimitResult> {
    const key = `rate_limit:${action}:${ip}`
    const now = Date.now()
    const windowMs = config.windowSeconds * 1000

    // Lua 脚本：原子地清除过期条目、添加当前请求、返回当前窗口内请求数
    const luaScript = `
    local key = KEYS[1]
    local now = tonumber(ARGV[1])
    local windowMs = tonumber(ARGV[2])
    local maxRequests = tonumber(ARGV[3])
    local expireSeconds = tonumber(ARGV[4])

    -- 移除窗口之前的条目
    redis.call('ZREMRANGEBYSCORE', key, '-inf', now - windowMs)

    -- 当前窗口内的请求数
    local count = redis.call('ZCARD', key)

    if count < maxRequests then
      -- 未超限，添加当前请求
      redis.call('ZADD', key, now, now .. ':' .. math.random(100000))
      redis.call('EXPIRE', key, expireSeconds)
      return { 0, maxRequests - count - 1, 0 }
    else
      -- 已超限，计算最早条目的过期时间
      local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
      local retryAfterMs = 0
      if #oldest >= 2 then
        retryAfterMs = tonumber(oldest[2]) + windowMs - now
        if retryAfterMs < 0 then retryAfterMs = 0 end
      end
      return { 1, 0, retryAfterMs }
    end
  `

    try {
        const result = await (redis as ReturnType<typeof redis.duplicate>).eval(
            luaScript,
            1,
            key,
            now,
            windowMs,
            config.maxRequests,
            config.windowSeconds + 10, // TTL 略长于窗口以防边界
        ) as [number, number, number]

        return {
            limited: result[0] === 1,
            remaining: result[1],
            retryAfterSeconds: Math.ceil(result[2] / 1000),
        }
    } catch (error) {
        // Redis 不可用时记录限频告警并切入进程内有界滑动窗口兜底，既避免阻塞正常登录又阻止故障期无限制暴力破解
        redisFailureCountSinceWarn += 1
        if (now - lastRedisFailureWarnAt >= REDIS_WARN_THROTTLE_MS) {
            const suppressed = redisFailureCountSinceWarn - 1
            lastRedisFailureWarnAt = now
            redisFailureCountSinceWarn = 0
            logWarn('[RateLimit] Redis unavailable; falling back to in-memory sliding window', {
                action,
                suppressedCount: suppressed,
                error: error instanceof Error ? error.message : String(error),
            })
        }
        return checkMemoryFallbackRateLimit(key, now, config)
    }
}

// ============================================================
// 辅助：提取客户端 IP
// ============================================================

/**
 * 从 NextRequest 提取客户端真实 IP。
 * 依次检查常见反向代理头，最终回退到 127.0.0.1。
 */
export function getClientIp(req: NextRequest): string {
    // 优先使用反代（Nginx $remote_addr）覆盖写入的 x-real-ip，避免客户端伪造 x-forwarded-for 首项绕过限流
    const realIp = req.headers.get('x-real-ip')
    if (realIp) {
        const trimmed = realIp.trim()
        if (trimmed) return trimmed
    }

    // 回退 x-forwarded-for 时取最右侧（最靠近可信反代追加的）IP，而非客户端可控的最左侧
    const forwarded = req.headers.get('x-forwarded-for')
    if (forwarded) {
        const parts = forwarded.split(',').map((part) => part.trim()).filter(Boolean)
        const rightmost = parts[parts.length - 1]
        if (rightmost) return rightmost
    }

    // Next.js 14+ 的 ip 属性
    if ('ip' in req && typeof (req as NextRequest & { ip?: string }).ip === 'string') {
        return (req as NextRequest & { ip?: string }).ip!
    }

    if (process.env.NODE_ENV === 'production') {
        const now = Date.now()
        missingIpCountSinceWarn += 1
        if (now - lastMissingIpWarnAt >= MISSING_IP_WARN_THROTTLE_MS) {
            const suppressed = missingIpCountSinceWarn - 1
            lastMissingIpWarnAt = now
            missingIpCountSinceWarn = 0
            logWarn('[RateLimit] Missing reverse-proxy IP headers; falling back to shared 127.0.0.1 bucket', {
                suppressedCount: suppressed,
                path: req.nextUrl?.pathname || 'unknown',
            })
        }
    }

    return '127.0.0.1'
}
