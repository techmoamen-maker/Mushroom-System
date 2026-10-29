import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Request } from 'express'
import type { ServerContext } from './context'
import { ApiError } from './errors'
import type { DeviceDoc } from '../../src/lib/data/schema/group-identity'

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

/** 32-character opaque key from 20 random bytes (base32, no padding). */
export function generateDeviceKey(): string {
  const bytes = randomBytes(20)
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
  return createHash('sha256').update(`${pepper}:${key}`).digest('hex')
}

function safeEqualHex(a: string, b: string): boolean {
  const left = Buffer.from(a, 'hex')
  const right = Buffer.from(b, 'hex')
  return left.length === right.length && timingSafeEqual(left, right)
}

export async function authenticateDevice(
  ctx: ServerContext,
  req: Request,
): Promise<DeviceDoc & { id: string }> {
  if (ctx.devicePepper === null) {
    throw ApiError.make('INTERNAL', {
      field: 'DEVICE_KEY_PEPPER',
      reason: 'DEVICE_KEY_PEPPER is not configured',
    })
  }
  const header = req.headers['x-device-key']
  if (typeof header !== 'string' || header.trim() === '') {
    throw ApiError.make('DEVICE_UNAUTHORIZED')
  }
  const presented = hashDeviceKey(header.trim(), ctx.devicePepper)
  // The hash is deterministic, so look the device up by it: a farm with more probes than one
  // page must still authenticate every one of them.
  const page = await ctx.repo.list<DeviceDoc & { id: string }>('devices', {
    limit: 1,
    cursor: null,
    sortField: 'created_at',
    direction: 'asc',
    filters: [
      { field: 'key_hash', op: '==', value: presented },
      { field: 'is_active', op: '==', value: true },
    ],
    includeDeleted: false,
  })
  const device = page.data[0]
  if (device !== undefined && device.key_hash !== null && safeEqualHex(presented, device.key_hash)) {
    return device
  }
  throw ApiError.make('DEVICE_UNAUTHORIZED')
}
