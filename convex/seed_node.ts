'use node'

import { v } from 'convex/values'
import { devPinIsFromEnv, devPins } from '../api/lib/dev-pins'
import { devSaltFor, hashPin } from '../api/lib/pin'
import { internal } from './_generated/api'
import { internalAction } from './_generated/server'

/**
 * A seed rewrites the four accounts' PIN hashes, so it must never reach a production
 * deployment by accident. `CONVEX_DEPLOYMENT` is `prod:<name>` in production and
 * `dev:<name>` in development.
 */
function isProduction(): boolean {
  const deployment = process.env.CONVEX_DEPLOYMENT ?? ''
  return deployment.startsWith('prod:') || /\bprod\b/i.test(deployment)
}

/** Dev-only: seeds the test users and baseline master data. */
export const run = internalAction({
  args: {},
  returns: v.object({ written: v.number(), skipped: v.number() }),
  handler: async (ctx): Promise<{ written: number; skipped: number }> => {
    if (isProduction()) {
      throw new Error(
        'Refusing to seed a production deployment. Run this against the dev deployment instead.',
      )
    }
    const pins = Object.entries(devPins()).map(([id, pin]) => ({
      id,
      pinHash: hashPin(pin, devSaltFor(id)),
    }))
    // The PIN is minted inside this action, so it exists nowhere else. Print it once, here, where the
    // operator running `npx convex run` can read it — never write it to a file. This action refuses to run
    // against a production deployment, so the value only ever reaches a development deployment's log.
    for (const [id, pin] of Object.entries(devPins())) {
      if (!devPinIsFromEnv(id)) {
        console.log(`seeded PIN for user ${id}: ${pin}`)
      }
    }
    const result: { written: number; skipped: number } = await ctx.runMutation(
      internal.seed.seedDev,
      { pins },
    )
    return result
  },
})
