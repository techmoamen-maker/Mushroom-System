import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * A four-digit PIN is a credential, and a credential that reaches a repository is a credential that leaked.
 * The seeded PINs were committed from the early history of this repository and stayed in the tree until they
 * were rotated on the live server. This test is the fence that keeps them out again.
 *
 * It reads the working tree the way git sees it — tracked files plus untracked files that are not ignored —
 * so a PIN cannot slip in through a new file that has not been added yet. Ignored files (`.env.qa`, build
 * output, screenshots) are out of scope by design: that is where the live credentials live.
 *
 * The test carries no credential of its own. It never names a PIN; it recognises one by shape.
 */

/**
 * Four-digit values that are demonstrably not credentials, and why each one is safe to keep in the tree.
 * Every entry here is a public, non-secret value: a year, a money limit, a local port, or the "weak PIN"
 * that the server is supposed to *reject* — a PIN that is worthless by definition is worthless to steal.
 */
const ALLOWED_LITERALS = new Map<string, string>([
  ['0000', 'the weakest PIN; used to prove the server rejects it'],
  ['1111', 'a repeated-digit PIN; used to prove the server rejects it'],
  ['1234', 'a trivial PIN; used to prove the server rejects it'],
  ['4321', 'a trivial PIN; used to prove the server rejects it'],
  ['9999', 'a trivial PIN; used to prove the server rejects it'],
  ['2024', 'a year'],
  ['1000', 'a weight or amount in piastres'],
  ['2000', 'a weight or amount in piastres'],
  ['2500', 'a weight or amount in piastres'],
  ['5000', 'a weight or amount in piastres'],
  ['7500', 'a credit limit in piastres'],
  ['9000', 'a weight or amount in piastres'],
  ['9001', 'a fixture id'],
  ['9002', 'a fixture id'],
  ['1200', 'a CO2 ceiling in ppm for pinning/cropping'],
  ['3000', 'a CO2 ceiling in ppm for casing'],
  ['2469', 'basis points'],
  ['4173', 'the local e2e server port'],
])

/** The file types that can hold a credential. */
const TEXT_EXTENSIONS = /\.(ts|tsx|mjs|cjs|js|jsx|json|md|sh|bash|yml|yaml|css|html|toml)$/i

/**
 * Dotfiles and config templates hold credentials too: a `.env.example` that documents a real PIN is a leak
 * with a friendly name. A dotfile with no extension (`.gitignore`, `.vercelignore`) or one that ends in a
 * template suffix (`.env.qa.example`) is in scope as well.
 */
const DOTFILE = /(^|\/)\.[^/]*(\.(example|template|sample))?$/

/** Files that are generated or carry no hand-written credential. */
const EXCLUDED_FILES = new Set(['package-lock.json'])

/** The env file that holds the live QA PINs. Gitignored, never committed. */
const LIVE_ENV_FILE = '.env.qa'

function git(args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
}

function isGitRepo(): boolean {
  try {
    return git(['rev-parse', '--is-inside-work-tree']).trim() === 'true'
  } catch {
    return false
  }
}

/**
 * Every file in the working tree that git tracks or would track, minus the ignored ones. A tracked path that
 * no longer exists on disk (a file that was moved in this working tree) is skipped: there is nothing in it to
 * leak.
 */
function candidateFiles(): string[] {
  const listed = git(['ls-files', '--cached', '--others', '--exclude-standard'])
  return listed
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .filter((file) => !EXCLUDED_FILES.has(file))
    .filter((file) => TEXT_EXTENSIONS.test(file) || DOTFILE.test(file))
    .filter((file) => existsSync(file))
}

/** A quoted four-digit literal, wherever it sits in the line. */
const QUOTED_LITERAL = /['"`]([0-9]{4})['"`]/g

/**
 * A four-digit PIN spelled out as its digits: an array of four single-digit strings. The example is left
 * out on purpose — writing one here would put the very pattern this rule hunts for back into the tree.
 */
const SPLIT_DIGITS = /\[\s*['"`]([0-9])['"`]\s*,\s*['"`]([0-9])['"`]\s*,\s*['"`]([0-9])['"`]\s*,\s*['"`]([0-9])['"`]\s*\]/g

/**
 * A four-digit number assigned to something that names a credential, e.g. `pin: 1234` or `OWNER_PIN = 1234`.
 * The identifier has to sit immediately next to the number, which keeps ordinary prose out of the match.
 */
const CREDENTIAL_ASSIGNMENT =
  /(pin|passw|secret|credential)[A-Za-z0-9_]*\s*[:=]\s*['"`]?([0-9]{4})\b/gi

/**
 * An ascending run of four digits is an enumeration of ids, not a PIN: a list of the four user ids is a
 * list of users. Only a sequence that is not an ascending run can be a credential.
 */
function isAscendingRun(digits: string): boolean {
  return digits
    .split('')
    .map(Number)
    .every((digit, index) => index === 0 || digit === (digits.charCodeAt(index - 1) - 48) + 1)
}

/**
 * The PINs that are live right now, read from the gitignored env file. When the file is absent — on CI, on a
 * fresh clone — this is empty and the rule below has nothing to check.
 */
function livePins(): string[] {
  if (!existsSync(LIVE_ENV_FILE)) return []
  const content = readFileSync(LIVE_ENV_FILE, 'utf8')
  const pins: string[] = []
  for (const line of content.split('\n')) {
    const match = /^\s*(?:export\s+)?(QA_PIN_[A-Z0-9_]+|PIN_USER_[0-9]+)\s*=\s*['"`]?([^'"`\s#]+)/.exec(line)
    const value = match?.[2]
    if (value !== undefined && /^[0-9]{4,}$/.test(value)) pins.push(value)
  }
  return pins
}

describe('no credential in the tree', () => {
  const inRepo = isGitRepo()

  it.skipIf(!inRepo)('has no four-digit literal outside the documented allowlist', () => {
    const offenders: string[] = []
    for (const file of candidateFiles()) {
      const content = readFileSync(file, 'utf8')
      for (const [index, line] of content.split('\n').entries()) {
        for (const match of line.matchAll(QUOTED_LITERAL)) {
          const value = match[1]
          if (value === undefined || ALLOWED_LITERALS.has(value)) continue
          offenders.push(`${file}:${index + 1}: ${line.trim()}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it.skipIf(!inRepo)('has no PIN spelled out as separate digits', () => {
    const offenders: string[] = []
    for (const file of candidateFiles()) {
      const content = readFileSync(file, 'utf8')
      for (const match of content.matchAll(SPLIT_DIGITS)) {
        const digits = `${match[1] ?? ''}${match[2] ?? ''}${match[3] ?? ''}${match[4] ?? ''}`
        if (isAscendingRun(digits)) continue
        offenders.push(`${file}: ${digits}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it.skipIf(!inRepo)('has no number assigned to a credential name', () => {
    const offenders: string[] = []
    for (const file of candidateFiles()) {
      const content = readFileSync(file, 'utf8')
      for (const [index, line] of content.split('\n').entries()) {
        for (const match of line.matchAll(CREDENTIAL_ASSIGNMENT)) {
          const value = match[2]
          if (value === undefined || ALLOWED_LITERALS.has(value)) continue
          offenders.push(`${file}:${index + 1}: ${line.trim()}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it.skipIf(!inRepo)('has no live PIN from the ignored env file in the tree', () => {
    const pins = livePins()
    if (pins.length === 0) return
    const offenders: string[] = []
    for (const file of candidateFiles()) {
      const content = readFileSync(file, 'utf8')
      for (const pin of pins) {
        // Token boundaries only: a PIN that is a digit run inside a longer number — a timing in a
        // Lighthouse report, a byte count — is a coincidence, not a credential.
        const pattern = new RegExp(`(?<![0-9A-Za-z_])${pin}(?![0-9A-Za-z_])`)
        if (pattern.test(content)) {
          offenders.push(`${file}: contains a live PIN`)
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it('documents every allowed literal', () => {
    // A value without a stated reason is a value nobody will remember to review.
    for (const [value, reason] of ALLOWED_LITERALS) {
      expect(reason.length).toBeGreaterThan(0)
      expect(value).toMatch(/^[0-9]{4}$/)
    }
  })
})
