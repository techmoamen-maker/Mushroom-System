import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'

export const PIN_SALT_BYTES = 16
export const SCRYPT_KEYLEN = 64
export const PIN_HASH_RE = /^[0-9a-f]{32}:[0-9a-f]{128}$/

export function hashPin(pin: string, saltHex?: string): string {
  const salt = saltHex ?? randomBytes(PIN_SALT_BYTES).toString('hex')
  const key = scryptSync(pin, salt, SCRYPT_KEYLEN)
  return `${salt}:${key.toString('hex')}`
}

export function verifyPinHash(pin: string, stored: string): boolean {
  if (!PIN_HASH_RE.test(stored)) {
    return false
  }
  const [salt, expectedHex] = stored.split(':') as [string, string]
  const actual = scryptSync(pin, salt, SCRYPT_KEYLEN)
  const expected = Buffer.from(expectedHex, 'hex')
  if (expected.length !== actual.length) {
    return false
  }
  return timingSafeEqual(actual, expected)
}

/**
 * Deterministic salt used only by `seed.ts --with-documented-pins` (dev/test only).
 * Production hashes come from `npm run hash-pins` and are never derived here.
 */
export function documentedSaltFor(userId: string): string {
  return hashPin(`salt:${userId}`, '00000000000000000000000000000000')
    .split(':')[1]!
    .slice(0, 32)
}
