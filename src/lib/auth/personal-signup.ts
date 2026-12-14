import { createHash, randomBytes, randomInt } from 'node:crypto'
import bcrypt from 'bcryptjs'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { redis } from '@/lib/redis'
import { ApiError } from '@/lib/api-errors'
import { decryptApiKey, encryptApiKey } from '@/lib/crypto-utils'
import { dispatchVerificationSms } from '@/lib/sms'
import { checkRateLimit } from '@/lib/rate-limit'
import { BoundedTtlStore } from '@/lib/ttl-memory-store'

const UNAMBIGUOUS_BASE32 = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'
const SMS_CODE_TTL_SEC = 300
const SMS_COOLDOWN_SEC = 60
const SMS_DAILY_PHONE_LIMIT = 10
const SMS_DAILY_TTL_SEC = 86_400
const AUTO_SIGNIN_TTL_SEC = 60
export const PERSONAL_PASSWORD_MIN_LENGTH = 8
export const PERSONAL_PASSWORD_MAX_LENGTH = 128

const memoryFallbackStore = new BoundedTtlStore(5_000)

export function _resetSmsMemoryStoreForTest() {
  memoryFallbackStore.clear()
}

function shanghaiCompactDate(date = new Date()): string {
  const shifted = new Date(date.getTime() + 8 * 3600_000)
  return shifted.toISOString().slice(0, 10).replace(/-/g, '')
}

async function storeSetEx(key: string, ttlSec: number, value: string) {
  try {
    if (typeof redis?.set === 'function' && redis.status === 'ready') {
      await redis.set(key, value, 'EX', ttlSec)
      return
    }
  } catch {
    // Fall through to in-memory fallback only when Redis is unavailable.
  }
  memoryFallbackStore.set(key, value, ttlSec)
}

async function storeSetNxEx(key: string, ttlSec: number, value: string): Promise<boolean> {
  try {
    if (typeof redis?.set === 'function' && redis.status === 'ready') {
      const res = await redis.set(key, value, 'EX', ttlSec, 'NX')
      return res === 'OK'
    }
  } catch {
    // Fall through to in-memory fallback when Redis is unavailable.
  }
  return memoryFallbackStore.setNx(key, value, ttlSec)
}

async function storeGet(key: string): Promise<string | null> {
  try {
    if (typeof redis?.get === 'function' && redis.status === 'ready') {
      return await redis.get(key)
    }
  } catch {
    // Fallback
  }
  return memoryFallbackStore.get(key)
}

async function storeDel(key: string) {
  try {
    if (typeof redis?.del === 'function' && redis.status === 'ready') {
      await redis.del(key)
      return
    }
  } catch {
    // Fallback
  }
  memoryFallbackStore.delete(key)
}

async function storeGetDel(key: string): Promise<string | null> {
  try {
    if (typeof redis?.call === 'function' && redis.status === 'ready') {
      const val = await redis.call('GETDEL', key)
      return typeof val === 'string' ? val : null
    }
  } catch {
    // Fallback if Redis < 6.2 or offline
  }
  const val = await storeGet(key)
  if (val !== null) {
    await storeDel(key)
  }
  return val
}

export function tryNormalizeChinesePhone(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const compact = raw.trim().replace(/[\s\-()]/g, '').replace(/^(?:\+?86|0086)/, '')
  return /^1[3-9]\d{9}$/.test(compact) ? compact : null
}

export function normalizeChinesePhone(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new ApiError('INVALID_PARAMS', { message: '请输入 11 位中国大陆手机号。' })
  }
  const compact = tryNormalizeChinesePhone(raw)
  if (!compact) {
    throw new ApiError('INVALID_PARAMS', { message: '手机号格式不正确，请输入有效的 11 位手机号。' })
  }
  return compact
}

export function hashPhone(normalizedPhone: string): string {
  const pepper = process.env.PHONE_HASH_PEPPER || process.env.NEXTAUTH_SECRET || 'lanmiao_phone_salt'
  return createHash('sha256').update(`lm_phone:${normalizedPhone}:${pepper}`, 'utf8').digest('hex')
}

export function maskPhone(normalizedPhone: string): string {
  if (normalizedPhone.length < 7) return '***'
  return `${normalizedPhone.slice(0, 3)}****${normalizedPhone.slice(-4)}`
}

export function tryEncryptPhone(normalizedPhone: string): string | null {
  const clean = tryNormalizeChinesePhone(normalizedPhone)
  if (!clean) return null
  if (!process.env.API_ENCRYPTION_KEY && !process.env.NEXTAUTH_SECRET) {
    return null
  }
  try {
    return encryptApiKey(clean)
  } catch {
    return null
  }
}

export function decryptPhone(ciphertext: string | null | undefined): string | null {
  if (!ciphertext || typeof ciphertext !== 'string') return null
  if (!process.env.API_ENCRYPTION_KEY && !process.env.NEXTAUTH_SECRET) {
    return null
  }
  try {
    const plain = decryptApiKey(ciphertext)
    return tryNormalizeChinesePhone(plain) ?? (plain.trim() || null)
  } catch {
    return null
  }
}

/**
 * Resolves the phone display value for the :8080 platform admin portal:
 * decrypts stored full phone when available, falling back to phoneMasked
 * for legacy accounts that haven't logged in since phoneEncrypted was added.
 */
export function resolveAdminPhone(user?: {
  phoneEncrypted?: string | null
  phoneMasked?: string | null
} | null): string | null {
  if (!user) return null
  return decryptPhone(user.phoneEncrypted) ?? user.phoneMasked ?? null
}

/**
 * Builds User phone search clauses matching both masked substrings and full 11-digit phone hashes.
 */
export function buildAdminPhoneSearchClauses(query: string): Array<Record<string, unknown>> {
  const clauses: Array<Record<string, unknown>> = [{ phoneMasked: { contains: query } }]
  const normalized = tryNormalizeChinesePhone(query)
  if (normalized) {
    clauses.push({ phoneHash: hashPhone(normalized) })
  }
  return clauses
}

export function generateNeutralNickname(): string {
  const token = randomBytes(2).toString('hex').toUpperCase()
  return `创作者_${token}`
}

/**
 * v3.1 unified primary Share Code (`M` + 7 unambiguous Base32 chars).
 * Upgrades in-place when the holder becomes a distributor; legacy `U`/`R` codes remain fully supported.
 */
export function generatePersonalShareCode(): string {
  let code = 'M'
  for (let i = 0; i < 7; i += 1) {
    code += UNAMBIGUOUS_BASE32[randomInt(0, UNAMBIGUOUS_BASE32.length)]
  }
  return code
}

export function generatePersonalInviteCode(): string {
  return generatePersonalShareCode()
}

async function storeIncrWithTtl(key: string, ttlSec: number): Promise<number> {
  try {
    if (typeof redis?.incr === 'function' && redis.status === 'ready') {
      const next = await redis.incr(key)
      if (next === 1 && typeof redis.expire === 'function') {
        await redis.expire(key, ttlSec)
      }
      return next
    }
  } catch {
    // Fallback
  }
  return memoryFallbackStore.incr(key, ttlSec)
}

const VERIFY_SMS_CODE_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 'MISSING' end
local pttl = redis.call('PTTL', KEYS[1])
if pttl <= 0 then
  redis.call('DEL', KEYS[1])
  return 'MISSING'
end
local ok, data = pcall(cjson.decode, raw)
if not ok or type(data) ~= 'table' or type(data.codeHash) ~= 'string' then
  redis.call('DEL', KEYS[1])
  return 'CORRUPT'
end
if ARGV[2] ~= '' and data.purpose and data.purpose ~= ARGV[2] then
  return 'WRONG_PURPOSE'
end
if data.codeHash == ARGV[1] then
  redis.call('DEL', KEYS[1])
  return 'OK'
end
local nextAttempts = (tonumber(data.attempts) or 0) + 1
if nextAttempts >= 5 then
  redis.call('DEL', KEYS[1])
  return 'LOCKED'
end
data.attempts = nextAttempts
redis.call('SET', KEYS[1], cjson.encode(data), 'PX', pttl)
return 'MISMATCH'
`

export async function sendPersonalSmsCode(params: {
  phone: string
  purpose?: 'register' | 'login'
  clientIp?: string | null
}) {
  const normalizedPhone = normalizeChinesePhone(params.phone)
  const phoneHash = hashPhone(normalizedPhone)

  const normalizedIp = typeof params.clientIp === 'string' && params.clientIp.trim()
    ? params.clientIp.trim()
    : 'unknown'
  const ipRate = await checkRateLimit('auth:sms:ip', normalizedIp, {
    windowSeconds: 3600,
    maxRequests: 20,
  })
  if (ipRate.limited) {
    throw new ApiError('CONFLICT', { message: '当前网络请求短信过于频繁，请稍后再试。' })
  }

  const dayKey = `nori:sms:day:${phoneHash}:${shanghaiCompactDate()}`
  const dailyCountRaw = await storeGet(dayKey)
  const dailyCount = Number(dailyCountRaw || 0)
  if (dailyCount >= SMS_DAILY_PHONE_LIMIT) {
    throw new ApiError('CONFLICT', {
      code: 'SMS_DAILY_LIMIT_EXCEEDED',
      message: '该手机号今日获取验证码次数已达上限（10 次），请明天再试。',
    })
  }

  const cdKey = `nori:sms:cd:${phoneHash}`
  const acquired = await storeSetNxEx(cdKey, SMS_COOLDOWN_SEC, '1')
  if (!acquired) {
    throw new ApiError('CONFLICT', { message: '验证码发送过于频繁，请 60 秒后再试。' })
  }

  const code = String(randomInt(100_000, 1_000_000))
  const codeHash = createHash('sha256').update(`${phoneHash}:${code}`).digest('hex')
  const codeKey = `nori:sms:code:${phoneHash}`
  await storeSetEx(
    codeKey,
    SMS_CODE_TTL_SEC,
    JSON.stringify({ codeHash, attempts: 0, purpose: params.purpose || 'register' }),
  )

  let dispatched
  try {
    dispatched = await dispatchVerificationSms({
      phone: normalizedPhone,
      code,
      validMinutes: Math.round(SMS_CODE_TTL_SEC / 60),
      purpose: params.purpose || 'register',
    })
  } catch (err) {
    // Roll back cooldown lock and verification code immediately so transient gateway
    // errors never lock a user out for 60s or leave orphaned codes behind.
    await Promise.all([storeDel(cdKey), storeDel(codeKey)])
    throw err
  }

  await storeIncrWithTtl(dayKey, SMS_DAILY_TTL_SEC)

  return {
    phoneMasked: maskPhone(normalizedPhone),
    expiresInSec: SMS_CODE_TTL_SEC,
    cooldownSec: SMS_COOLDOWN_SEC,
    ...(dispatched.provider === 'sandbox' && dispatched.sandboxPreviewCode
      ? { sandboxPreviewCode: dispatched.sandboxPreviewCode }
      : {}),
  }
}

export async function verifyAndConsumeSmsCode(
  phoneRaw: string,
  codeRaw: string,
  expectedPurpose?: 'register' | 'login',
): Promise<{
  normalizedPhone: string
  phoneHash: string
  phoneMasked: string
}> {
  const normalizedPhone = normalizeChinesePhone(phoneRaw)
  const smsCode = typeof codeRaw === 'string' ? codeRaw.trim() : ''
  if (!/^\d{6}$/.test(smsCode)) {
    throw new ApiError('INVALID_PARAMS', { message: '请输入 6 位数字短信验证码。' })
  }

  const phoneHash = hashPhone(normalizedPhone)
  const key = `nori:sms:code:${phoneHash}`
  const candidateHash = createHash('sha256').update(`${phoneHash}:${smsCode}`).digest('hex')

  // ADM-043 / BILL-058: Atomic Redis Lua verification (purpose binding + PTTL preservation + single-use DEL)
  let luaStatus: string | null = null
  try {
    if (typeof redis?.eval === 'function' && redis.status === 'ready') {
      const res = await redis.eval(VERIFY_SMS_CODE_LUA, 1, key, candidateHash, expectedPurpose || '')
      if (typeof res === 'string') luaStatus = res
    }
  } catch {
    luaStatus = null
  }

  if (luaStatus !== null) {
    if (luaStatus === 'OK') {
      return { normalizedPhone, phoneHash, phoneMasked: maskPhone(normalizedPhone) }
    }
    if (luaStatus === 'MISSING') {
      throw new ApiError('INVALID_PARAMS', { message: '验证码已过期或不存在，请重新获取。' })
    }
    if (luaStatus === 'CORRUPT') {
      throw new ApiError('INVALID_PARAMS', { message: '验证码已失效，请重新获取。' })
    }
    if (luaStatus === 'WRONG_PURPOSE') {
      throw new ApiError('INVALID_PARAMS', { message: '验证码用途不匹配，请重新获取。' })
    }
    if (luaStatus === 'LOCKED') {
      throw new ApiError('INVALID_PARAMS', { message: '验证码错误次数过多，请重新获取。' })
    }
    throw new ApiError('INVALID_PARAMS', { message: '短信验证码不正确。' })
  }

  // In-memory / non-Lua fallback (preserves original expiresAt!)
  const memItem = memoryFallbackStore.getEntry(key)
  const raw = memItem ? memItem.value : await storeGet(key)
  if (!raw) {
    throw new ApiError('INVALID_PARAMS', { message: '验证码已过期或不存在，请重新获取。' })
  }

  let parsed: { codeHash: string; attempts: number; purpose?: string }
  try {
    parsed = JSON.parse(raw) as { codeHash: string; attempts: number; purpose?: string }
  } catch {
    await storeDel(key)
    throw new ApiError('INVALID_PARAMS', { message: '验证码已失效，请重新获取。' })
  }

  if (expectedPurpose && parsed.purpose && parsed.purpose !== expectedPurpose) {
    throw new ApiError('INVALID_PARAMS', { message: '验证码用途不匹配，请重新获取。' })
  }

  if (candidateHash !== parsed.codeHash) {
    const nextAttempts = (parsed.attempts || 0) + 1
    if (nextAttempts >= 5) {
      await storeDel(key)
      throw new ApiError('INVALID_PARAMS', { message: '验证码错误次数过多，请重新获取。' })
    }
    const nextRaw = JSON.stringify({ ...parsed, attempts: nextAttempts })
    if (memItem) {
      memoryFallbackStore.setWithExpiresAt(key, nextRaw, memItem.expiresAt)
    } else {
      await storeSetEx(key, SMS_CODE_TTL_SEC, nextRaw)
    }
    throw new ApiError('INVALID_PARAMS', { message: '短信验证码不正确。' })
  }

  await storeDel(key)
  return {
    normalizedPhone,
    phoneHash,
    phoneMasked: maskPhone(normalizedPhone),
  }
}

export async function issueAutoSignInToken(userId: string): Promise<string> {
  const token = randomBytes(32).toString('hex')
  const tokenHash = createHash('sha256').update(token, 'utf8').digest('hex')
  await storeSetEx(`nori:autosignin:${tokenHash}`, AUTO_SIGNIN_TTL_SEC, userId)
  return token
}

export async function consumeAutoSignInToken(token: string): Promise<string | null> {
  if (!token || typeof token !== 'string' || token.trim().length < 16) return null
  const tokenHash = createHash('sha256').update(token.trim(), 'utf8').digest('hex')
  return await storeGetDel(`nori:autosignin:${tokenHash}`)
}

async function allocateUniqueNicknameAndInvite(tx: Prisma.TransactionClient) {
  for (let i = 0; i < 6; i += 1) {
    const candidateName = i < 3 ? generateNeutralNickname() : `创作者_${randomBytes(3).toString('hex').toUpperCase()}`
    const candidateInvite = generatePersonalInviteCode()
    const [nameConflict, inviteConflict] = await Promise.all([
      tx.user.findUnique({ where: { name: candidateName }, select: { id: true } }),
      tx.user.findUnique({ where: { inviteCode: candidateInvite }, select: { id: true } }),
    ])
    if (!nameConflict && !inviteConflict) {
      return { name: candidateName, inviteCode: candidateInvite }
    }
  }
  return {
    name: `创作者_${randomBytes(4).toString('hex').toUpperCase()}`,
    inviteCode: `M${randomBytes(4).toString('hex').slice(0, 7).toUpperCase()}`,
  }
}

export async function registerPersonalUser(params: {
  phone: string
  smsCode: string
  password?: string | null
  inviteCode?: string | null
  intent?: string | null
  clientIp?: string | null
}) {
  // Validate optional password BEFORE consuming the single-use SMS verification code
  // so a password length typo never forces the user to request a brand-new SMS code.
  const rawPassword = typeof params.password === 'string' ? params.password : ''
  if (
    rawPassword.length > 0 &&
    (rawPassword.length < PERSONAL_PASSWORD_MIN_LENGTH || rawPassword.length > PERSONAL_PASSWORD_MAX_LENGTH)
  ) {
    throw new ApiError('INVALID_PARAMS', {
      message: '密码长度需为 8–128 个字符。',
    })
  }

  const { normalizedPhone, phoneHash, phoneMasked } = await verifyAndConsumeSmsCode(params.phone, params.smsCode, 'register')
  const phoneEncrypted = tryEncryptPhone(normalizedPhone)

  const existing = await prisma.user.findUnique({
    where: { phoneHash },
    select: { id: true, status: true },
  })
  if (existing && existing.status !== 'deleted') {
    throw new ApiError('CONFLICT', {
      code: 'PHONE_ALREADY_REGISTERED',
      message: '该手机号已注册个人账号，请直接使用手机号登录。',
    })
  }

  const now = new Date()
  const existingLedger = typeof prisma.phoneEligibilityLedger?.findUnique === 'function'
    ? await prisma.phoneEligibilityLedger.findUnique({ where: { phoneHash } })
    : null

  if (existingLedger?.cooldownUntil && existingLedger.cooldownUntil.getTime() > now.getTime()) {
    throw new ApiError('CONFLICT', {
      code: 'PHONE_COOLDOWN_ACTIVE',
      message: '该手机号处于注销/解绑冷静期内，请稍后再试。',
    })
  }

  const passwordHash = rawPassword.length > 0 ? await bcrypt.hash(rawPassword, 12) : null

  const cleanInviteInput = typeof params.inviteCode === 'string' && params.inviteCode.trim()
    ? params.inviteCode.trim().toUpperCase().slice(0, 16)
    : null

  const createdUser = await prisma.$transaction(async (tx) => {
    const { name, inviteCode } = await allocateUniqueNicknameAndInvite(tx)

    const user = await tx.user.create({
      data: {
        name,
        password: passwordHash,
        role: 'personal',
        roleLabel: '个人创作者',
        accountLayer: 'personal_user',
        billingOrigin: 'self_serve',
        status: 'active',
        passwordChangeRequired: false,
        permissions: Prisma.JsonNull,
        workspaceOwnerId: null,
        parentAccountId: null,
        phoneHash,
        phoneMasked,
        ...(phoneEncrypted ? { phoneEncrypted } : {}),
        inviteCode,
        membershipTier: 'free',
        ahaOfferExpiresAt: null,
        accessUnlockedAt: null,
        accessInviteCode: null,
        coinCredits: 0,
        pointCredits: 0,
        lastLoginAt: now,
      },
      select: {
        id: true,
        name: true,
        role: true,
        accountLayer: true,
        billingOrigin: true,
        phoneMasked: true,
        inviteCode: true,
        membershipTier: true,
        ahaOfferExpiresAt: true,
        accessUnlockedAt: true,
        accessInviteCode: true,
      },
    })

    await tx.workspaceTeamProfile.create({
      data: {
        userId: user.id,
        mode: 'personal',
        displayName: user.name,
        seatLimit: 1,
        teamSeatsFrozen: false,
      },
    })

    // Trial points are deferred until the user unlocks workspace access with a valid invite code.
    await tx.userBalance.create({
      data: {
        userId: user.id,
        balance: 0,
        frozenAmount: 0,
        totalSpent: 0,
      },
    })

    if (typeof tx.phoneEligibilityLedger?.upsert === 'function') {
      await tx.phoneEligibilityLedger.upsert({
        where: { phoneHash },
        create: {
          phoneHash,
          firstUserId: user.id,
          signupTrialGrantedAt: null,
        },
        update: {},
      })
    }

    return user
  })

  const autoSignInToken = await issueAutoSignInToken(createdUser.id)

  return {
    user: createdUser,
    hasPassword: Boolean(passwordHash),
    accessUnlocked: false,
    trialPointsGranted: 0,
    ahaOfferExpiresAt: null,
    referralCodePending: cleanInviteInput,
    intent: params.intent || 'personal',
    autoSignInToken,
  }
}
