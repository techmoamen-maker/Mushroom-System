import { constantTimeEqual, hexToBytesSafe, randomHex, sha256Hex } from './crypto'
import { rowsForFilters } from './db'
import { ApiError } from './errors'
import type { GenericDb } from './db'

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

/** 32-character opaque key from 20 random bytes (base32, no padding). */
export function generateDeviceKey(): string {
  const bytes = hexToBytesSafe(randomHex(20)) ?? new Uint8Array(20)
  let bits = 0
  let value = 0
  let out = ''
  for (const byte of bytes) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  return out
}

export function hashDeviceKey(key: string, pepper: string): string {
  return sha256Hex(`${pepper}:${key}`)
}

function safeEqualHex(a: string, b: string): boolean {
  const left = hexToBytesSafe(a)
  const right = hexToBytesSafe(b)
  if (left === null || right === null) {
    return false
  }
  return constantTimeEqual(left, right)
}

export function devicePepper(): string | null {
  const value = process.env.DEVICE_KEY_PEPPER
  return value === undefined || value.trim() === '' ? null : value
}

export interface DeviceRow extends Record<string, unknown> {
  id: string
}

export async function authenticateDevice(
  db: GenericDb,
  presentedKey: string | null,
): Promise<DeviceRow> {
  const pepper = devicePepper()
  if (pepper === null) {
    throw ApiError.make('INTERNAL', {
      field: 'DEVICE_KEY_PEPPER',
      reason: 'DEVICE_KEY_PEPPER is not configured',
    })
  }
  if (presentedKey === null || presentedKey.trim() === '') {
    throw ApiError.make('DEVICE_UNAUTHORIZED')
  }
  const presented = hashDeviceKey(presentedKey.trim(), pepper)
  // The hash is the selective predicate, so ask the schema's `by_key_hash` index for it — the answer a
  // probe gets must not depend on how many sensors the farm owns. `is_active` and `deleted_at` are
  // narrowed below because they are not what makes this row the right one.
  const rows = (await rowsForFilters(db, 'devices', [
    { field: 'key_hash', op: '==', value: presented },
  ])) as DeviceRow[]
  const device = rows.find(
    (row) =>
      row['key_hash'] === presented &&
      row['is_active'] === true &&
      (row['deleted_at'] === null || row['deleted_at'] === undefined),
  )
  if (device !== undefined && typeof device['key_hash'] === 'string') {
    if (safeEqualHex(presented, device['key_hash'])) {
      return device
    }
  }
  throw ApiError.make('DEVICE_UNAUTHORIZED')
}
