import { randomInt } from 'node:crypto'

/**
 * Dev/test PINs. This module is not a credential store.
 *
 * A production PIN is only ever read from the environment or minted server-side and
 * shown once in the terminal; it is never committed and never written to disk. Tests
 * still need *a* PIN to log in with, so one is minted here per process: random,
 * in memory only, and gone when the process exits.
 *
 * `PIN_USER_1..4` overrides the minted value. That is how an operator seeds a PIN they
 * already know (and how the QA scripts pin a known password for a live account).
 */

/** The user ids the seed creates. */
export const DEV_PIN_IDS = ['1', '2', '3', '4'] as const

export type DevPinId = (typeof DEV_PIN_IDS)[number]

/**
 * `convex/lib/validate.ts` refuses these as trivial and `api/lib/validate.ts` only
 * demands four digits. A minted PIN has to clear both gates, because the same value
 * can reach either validator depending on which backend is running.
 */
const TRIVIAL_PINS = new Set(['0000', '1111', '1234', '4321', '9999'])

function mintPin(): string {
  for (;;) {
    const pin = randomInt(1000, 10000).toString()
    if (TRIVIAL_PINS.has(pin)) {
      continue
    }
    // 1111, 2222, … are trivial too, and the seed would mint them now and then.
    if (/^(\d)\1{3}$/.test(pin)) {
      continue
    }
    return pin
  }
}

let minted: Record<string, string> | null = null

/**
 * The dev/test PIN for every seeded user, minted once per process.
 *
 * Stable within a process (so a test can seed and then log in) and different between
 * processes (so nothing in the repository can reproduce it).
 */
export function devPins(): Record<string, string> {
  if (minted !== null) {
    return minted
  }
  const out: Record<string, string> = {}
  for (const id of DEV_PIN_IDS) {
    const fromEnv = process.env[`PIN_USER_${id}`]
    out[id] = fromEnv !== undefined && fromEnv !== '' ? fromEnv : mintPin()
  }
  minted = out
  return out
}

/** The dev/test PIN of one seeded user. */
export function devPinFor(userId: string): string {
  const pin = devPins()[userId]
  if (pin === undefined) {
    throw new Error(`no dev PIN is defined for user ${userId}`)
  }
  return pin
}

/**
 * A fresh strong PIN for a user the test creates itself (a storekeeper, an accountant).
 * It belongs to no seeded account and to no deployed system.
 */
export function mintDevPin(): string {
  return mintPin()
}

/** True when the PIN came from the environment rather than from the minting loop. */
export function devPinIsFromEnv(userId: string): boolean {
  const fromEnv = process.env[`PIN_USER_${userId}`]
  return fromEnv !== undefined && fromEnv !== ''
}
