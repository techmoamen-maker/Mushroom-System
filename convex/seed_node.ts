'use node'

import { randomBytes, scryptSync } from 'node:crypto'
import { v } from 'convex/values'
import { internal } from './_generated/api'
import { internalAction } from './_generated/server'

const PIN_SALT_BYTES = 16
const SCRYPT_KEYLEN = 64

const DOCUMENTED_PINS: Record<string, string> = {
  '1': process.env.PIN_USER_1 ?? '',
  '2': process.env.PIN_USER_2 ?? '',
  '3': process.env.PIN_USER_3 ?? '',
  '4': process.env.PIN_USER_4 ?? '',
}

function hashPin(pin: string, saltHex?: string): string {
  const salt = saltHex ?? randomBytes(PIN_SALT_BYTES).toString('hex')
  const key = scryptSync(pin, salt, SCRYPT_KEYLEN)
  return `${salt}:${key.toString('hex')}`
}

/** Same deterministic salt as scripts/seed.ts (dev/test only). */
function documentedSaltFor(userId: string): string {
  return hashPin(`salt:${userId}`, '00000000000000000000000000000000').split(':')[1]!.slice(0, 32)
}

/** Dev-only: seeds the documented test users and baseline master data. */
export const run = internalAction({
  args: {},
  returns: v.object({ written: v.number(), skipped: v.number() }),
  handler: async (ctx): Promise<{ written: number; skipped: number }> => {
    const pins = Object.entries(DOCUMENTED_PINS).map(([id, pin]) => ({
      id,
      pinHash: hashPin(pin, documentedSaltFor(id)),
    }))
    const result: { written: number; skipped: number } = await ctx.runMutation(
      internal.seed.seedDev,
      { pins },
    )
    return result
  },
})
