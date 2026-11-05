#!/usr/bin/env node
// Exports the PRODUCTION Convex deployment (dynamic-rabbit-776) to a local ZIP
// under backups/. Read-only against production: it never writes or deletes
// anything there. The ZIP contains every table, including pin_hash values —
// keep it on this machine, never commit it (backups/ is gitignored).
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').replace('Z', '')
const dir = 'backups'
const file = join(dir, `prod-${stamp}.zip`)

if (existsSync(file)) {
  console.error(`refusing to overwrite ${file}`)
  process.exit(1)
}
mkdirSync(dir, { recursive: true })

const res = spawnSync(
  'npx',
  ['convex', 'export', '--prod', '--include-file-storage', '--path', file],
  { stdio: 'inherit' },
)
if (res.status !== 0) {
  process.exit(res.status ?? 1)
}
const { size } = statSync(file)
console.log(`backup written: ${file} (${size} bytes)`)
