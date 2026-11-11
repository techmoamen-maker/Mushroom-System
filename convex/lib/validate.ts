export const PIN_CODE_RE = /^\d{4}$/
export const FARM_DATE_RE = /^\d{4}-\d{2}-\d{2}$/
export const ID_STRING_RE = /^[\w\p{L}\p{N}.:-]+$/u
export const MONEY_STRING_RE = /^-?\d{1,15}$/

export const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/

export function isIsoUtc(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(value)) {
    return false
  }
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) {
    return false
  }
  return parsed.toISOString() === (parsed.getMilliseconds() === 0 ? value.replace('.000Z', 'Z') : value)
}

export function normaliseText(value: string): string {
  return value.normalize('NFC').replace(/\s+/g, ' ').trim()
}

export function isIdString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 120 && !/\s/.test(value)
}

export function isPinCode(value: unknown): value is string {
  return typeof value === 'string' && PIN_CODE_RE.test(value)
}

/** Trivial PINs: repeated (1111), sequential asc (1234), sequential desc (4321), all zeros (0000). */
export function isTrivialPin(pin: string): boolean {
  if (pin === '0000') return true
  if (pin === '1234' || pin === '4321') return true
  // Repeated digit: 1111, 2222, ..., 9999
  if (/^(\d)\1{3}$/.test(pin)) return true
  return false
}
