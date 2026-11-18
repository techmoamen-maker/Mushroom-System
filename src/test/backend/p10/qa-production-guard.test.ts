import { describe, expect, it } from 'vitest'
import { execSync } from 'child_process'
import { readFileSync } from 'fs'

/**
 * QA scripts must refuse to run against the production Convex deployment unless
 * `--force-production` is explicitly passed. This test verifies that by running
 * each guarded QA script without `--force-production` and confirming it throws
 * before making any network request.
 *
 * The guard (`qa/guard-prod.mjs`) checks:
 *   1. Target URL contains `dynamic-rabbit-776` (production Convex site)
 *   2. Target URL contains `mushroom-system-app-phi` (production Vercel app)
 *   3. NODE_ENV === 'production' or VERCEL_ENV === 'production'
 *   4. CONVEX_DEPLOYMENT starts with 'prod:' or contains 'prod'
 *
 * If any check matches and `--force-production` is absent, the script must throw
 * immediately — before any fetch/Playwright call.
 */

const QA_SCRIPTS = [
  'qa/live-cleanup-qa.mjs',
  'qa/live-crud-entities.mjs',
  'qa/live-crud-finish.mjs',
  'qa/live-pin-lockout.mjs',
  'qa/smoke-final.mjs',
  'qa/live-edit-qa.mjs',
  'qa/live-extended-e2e.mjs',
  'qa/live-crawl.mjs',
  'qa/live-crud-user.mjs',
  'qa/live-role-qa.mjs',
  'qa/live-smoke.mjs',
  'qa/restore-pin.mjs',
  'qa/sw-old-profile.mjs',
  'qa/sw-update-proof.mjs',
]

describe('QA scripts refuse production by default', () => {
  it.each(QA_SCRIPTS)('refuses production targeting without --force-production: %s', (script) => {
    const guardSrc = readFileSync('qa/guard-prod.mjs', 'utf8')

    // The guard must contain the production site/app markers
    expect(guardSrc).toContain('dynamic-rabbit-776')
    expect(guardSrc).toContain('mushroom-system-app-phi')
    expect(guardSrc).toContain('--force-production')

    // The script must import the guard
    const src = readFileSync(script, 'utf8')
    expect(src).toContain('assertNotProduction')

    // Running the script without --force-production should throw before network access.
    // We use tsx to run the .mjs; the script should exit non-zero quickly.
    let threw = false
    let stderr = ''
    try {
      execSync(`npx tsx ${script}`, {
        cwd: process.cwd(),
        timeout: 10_000,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (err) {
      threw = true
      const stderrPart = (err as { stderr?: Buffer | string }).stderr
      stderr = stderrPart ? stderrPart.toString() : ''
    }

    expect(threw).toBe(true)
    // The error message should mention production refusal
    expect(stderr).toMatch(/refus|Refus|production|Production/)
  })

  it('guard allows --force-production to bypass', () => {
    const guardSrc = readFileSync('qa/guard-prod.mjs', 'utf8')
    expect(guardSrc).toContain("process.argv.includes('--force-production')")
  })
})
