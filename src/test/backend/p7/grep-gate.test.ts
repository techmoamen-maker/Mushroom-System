import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOTS = ['api', 'src', 'scripts']
const SKIP_DIRS = new Set(['node_modules', 'dist', 'coverage', '.git'])
const SELF = 'src/test/backend/p7/grep-gate.test.ts'

function walk(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) {
      continue
    }
    const full = join(dir, entry)
    const stat = statSync(full)
    if (stat.isDirectory()) {
      out.push(...walk(full))
      continue
    }
    if (full.endsWith('.ts') || full.endsWith('.tsx')) {
      out.push(full)
    }
  }
  return out
}

interface Finding {
  file: string
  rule: string
  line: number
  text: string
}

const RULES: Array<{ name: string; pattern: RegExp }> = [
  { name: 'typescript suppression', pattern: /@ts-(ignore|expect-error|nocheck)/ },
  { name: 'any type', pattern: /(?::\s*any\b|\bas\s+any\b|<any>)/ },
  { name: 'empty catch', pattern: /catch\s*(?:\([^)]*\))?\s*\{\s*\}/ },
  { name: 'skipped test', pattern: /\b(?:it|test|describe)\.(?:skip|todo)\b/ },
  { name: 'localStorage', pattern: /\blocalStorage\b/ },
]

describe('P7 — grep gate', () => {
  const files = ROOTS.flatMap((root) => walk(root)).filter(
    (file) => relative('.', file).replaceAll('\\', '/') !== SELF,
  )

  it('scans the whole backend, client and scripts tree', () => {
    expect(files.length).toBeGreaterThan(30)
  })

  for (const rule of RULES) {
    it(`has no ${rule.name}`, () => {
      const findings: Finding[] = []
      for (const file of files) {
        const lines = readFileSync(file, 'utf8').split('\n')
        lines.forEach((text, index) => {
          if (rule.pattern.test(text)) {
            findings.push({
              file: relative('.', file).replaceAll('\\', '/'),
              rule: rule.name,
              line: index + 1,
              text: text.trim().slice(0, 160),
            })
          }
        })
      }
      expect(findings).toEqual([])
    })
  }

  it('keeps the legacy blob route retired rather than re-opened', () => {
    const index = readFileSync('api/index.ts', 'utf8')
    expect(index).toContain("app.post('/api/store'")
    expect(index).toContain('LEGACY_STORE_RETIRED')
    const errors = readFileSync('api/lib/errors.ts', 'utf8')
    expect(errors).toContain('LEGACY_STORE_RETIRED')
  })
})
