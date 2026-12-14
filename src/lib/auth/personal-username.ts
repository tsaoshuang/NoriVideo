export const PERSONAL_USERNAME_MIN_LENGTH = 2
export const PERSONAL_USERNAME_MAX_LENGTH = 64

export type PersonalUsernameValidationResult =
  | { ok: true; username: string }
  | { ok: false; code: 'INVALID_USERNAME'; message: string }

function hasControlOrAngleBracket(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f || code === 0x3c || code === 0x3e) {
      return true
    }
  }
  return false
}

export function isChinesePhoneLike(raw: string): boolean {
  const compact = raw
    .trim()
    .replace(/[\s\-()]/g, '')
    .replace(/^(?:\+?86|0086)/, '')
  return /^1[3-9]\d{9}$/.test(compact)
}

export function validatePersonalUsername(raw: unknown): PersonalUsernameValidationResult {
  if (typeof raw !== 'string') {
    return {
      ok: false,
      code: 'INVALID_USERNAME',
      message: '用户名长度需为 2–64 个字符。',
    }
  }

  const trimmed = raw.trim()
  if (
    trimmed.length < PERSONAL_USERNAME_MIN_LENGTH
    || trimmed.length > PERSONAL_USERNAME_MAX_LENGTH
  ) {
    return {
      ok: false,
      code: 'INVALID_USERNAME',
      message: '用户名长度需为 2–64 个字符。',
    }
  }

  if (hasControlOrAngleBracket(trimmed)) {
    return {
      ok: false,
      code: 'INVALID_USERNAME',
      message: '用户名不能包含控制字符或 < > 等特殊符号。',
    }
  }

  if (/^deleted-/i.test(trimmed)) {
    return {
      ok: false,
      code: 'INVALID_USERNAME',
      message: '该用户名格式为系统保留前缀，请更换其他名称。',
    }
  }

  if (isChinesePhoneLike(trimmed)) {
    return {
      ok: false,
      code: 'INVALID_USERNAME',
      message: '不能使用手机号格式作为用户名。',
    }
  }

  return {
    ok: true,
    username: trimmed,
  }
}
