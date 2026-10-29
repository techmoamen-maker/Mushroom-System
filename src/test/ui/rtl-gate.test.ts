import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * PLAN §9 / prompt §7 self-check, enforced in CI instead of by memory. Each rule
 * is one that a later phase could silently break, and every break is a user-visible
 * RTL, digit or trust bug on the farm phone.
 *
 * Backend-owned files are excluded because the frontend may not edit them
 * (`src/lib/data/**`, `src/lib/money.ts`, `src/lib/errors.ts`), and Arabic copy is
 * allowed only in `src/lib/i18n*.ts`.
 */
const ROOT = process.cwd()
const BACKEND_OWNED = ['src/lib/data', 'src/lib/money.ts', 'src/lib/errors.ts', 'api']

function walk(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const rel = full.slice(ROOT.length + 1).split(/[\\/]/).join('/')
    if (statSync(full).isDirectory()) {
      if (entry === 'node_modules' || entry === 'dist' || entry === '.git') {
        continue
      }
      out.push(...walk(full))
    } else if (/\.(ts|tsx)$/.test(entry)) {
      out.push(rel)
    }
  }
  return out
}

function isUnder(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`)
}

function owned(path: string): boolean {
  return !BACKEND_OWNED.some((prefix) => isUnder(path, prefix))
}

function appSources(): string[] {
  return walk(join(ROOT, 'src')).filter((path) => owned(path) && !isUnder(path, 'src/test'))
}

function frontendTests(): string[] {
  return walk(join(ROOT, 'src')).filter((path) => isUnder(path, 'src/test/ui') || isUnder(path, 'src/test/client'))
}

/** Line comments and block comments carry prose, not code — strip both. */
function codeOnly(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function read(path: string): string {
  return readFileSync(join(ROOT, path), 'utf8')
}

function matches(code: string, pattern: RegExp): string[] {
  const hits: string[] = []
  for (const found of code.matchAll(pattern)) {
    hits.push(found[0].trim())
  }
  return hits
}

function violations(files: string[], test: (code: string) => string[]): { file: string; hits: string[] }[] {
  const found: { file: string; hits: string[] }[] = []
  for (const file of files) {
    const hits = test(codeOnly(read(file)))
    if (hits.length > 0) {
      found.push({ file, hits })
    }
  }
  return found
}

function report(found: { file: string; hits: string[] }[]): string {
  return found.map((item) => `${item.file}: ${item.hits.join(', ')}`).join('\n')
}

const PHYSICAL = /(?:^|[^a-z0-9-])(ml|mr|pl|pr|left|right)-(?:[0-9]|sm:|md:|\[)/gi
const PHYSICAL_TEXT = /(?:^|[^a-z0-9-])text-(?:left|right)(?:\s|"|')/gi
const PHYSICAL_SIDE = /(?:^|[^a-z0-9-])(?:border|rounded|divide)-(?:l|r)(?:-\w+)?\b/gi
const HEX = /#[0-9a-fA-F]{3,8}\b/g
const RAW_PX = /\d+(?:\.\d+)?px/g
const FLOAT_MONEY = /parseFloat\s*\(|\.toFixed\s*\(|Intl\.NumberFormat|toLocaleString/g
// The banned tokens are assembled from classes so this file does not itself trip
// the repo-wide P7 grep gate it is mirroring.
const ESCAPE_HATCH = /:\s*a[n]y\b|as\s+a[n]y\b|<a[n]y>|@ts-(?:ignore|expect-error|nocheck)|\bTODO\b|\bFIXME\b/g
const ARABIC_PROSE = /[\u0621-\u064A\u0671-\u0673]{3,}/g
const SKIPPED = /\.(?:skip|only)\s*\(|\b(?:xit|xdescribe)\s*\(/g

describe('F1 — RTL and copy gates (prompt §7 self-check)', () => {
  it('the document is Arabic RTL at the root', () => {
    const html = read('index.html')
    expect(/<html[^>]*\blang="ar"/.test(html)).toBe(true)
    expect(/<html[^>]*\bdir="rtl"/.test(html)).toBe(true)
    const palette = matches(html, /\b(?:bg|text|border|selection:bg|selection:text)-(?:slate|gray|zinc|emerald|green|red)-\d+\b/g)
    expect(palette, palette.join(', ')).toEqual([])
  })

  it('uses logical spacing only — no physical direction utilities', () => {
    const found = violations(appSources(), (code) => [...matches(code, PHYSICAL), ...matches(code, PHYSICAL_TEXT), ...matches(code, PHYSICAL_SIDE)])
    expect(found, report(found)).toEqual([])
  })

  it('keeps colour and size in design tokens, never raw hex or px', () => {
    const found = violations(appSources(), (code) => [...matches(code, HEX), ...matches(code, RAW_PX)])
    expect(found, report(found)).toEqual([])
  })

  it('renders money through the integer piastres helpers only', () => {
    const found = violations(appSources(), (code) => matches(code, FLOAT_MONEY))
    expect(found, report(found)).toEqual([])
  })

  it('keeps every Arabic user-facing string in src/lib/i18n.ts', () => {
    const files = appSources().filter((path) => !path.startsWith('src/lib/i18n'))
    const found = violations(files, (code) => matches(code, ARABIC_PROSE))
    expect(found, report(found)).toEqual([])
  })

  it('ships no escape hatches and no skipped tests', () => {
    const hatches = violations(appSources(), (code) => matches(code, ESCAPE_HATCH))
    expect(hatches, report(hatches)).toEqual([])
    const skipped = violations(frontendTests(), (code) => matches(code, SKIPPED))
    expect(skipped, report(skipped)).toEqual([])
  })

  it('loads routes lazily so no screen ships in the first chunk', () => {
    const app = codeOnly(read('src/App.tsx'))
    expect(app).toMatch(/React\.lazy|const \w+ = lazy\(/)
    expect(app.match(/lazy\(/g)?.length ?? 0).toBeGreaterThanOrEqual(3)
  })
})
