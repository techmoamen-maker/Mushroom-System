import express from 'express'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { createApp } from '../api/index'
import { createServerContext } from '../api/lib/context'
import { MemoryRepo } from '../api/lib/repo/memory'
import { runSeed } from './seed'

/**
 * Test-only server for the Playwright offline suite (`src/test/e2e`).
 *
 * It is deliberately hermetic: the repo is `MemoryRepo`, so no request can reach Firestore or a Convex
 * deployment, and the session secret is generated fresh for the process and never printed. It serves the
 * built `dist/` on the same origin as `/api`, which is how `apiBaseUrl()` behaves when
 * `VITE_CONVEX_SITE_URL` is unset, so the browser exercises the real client stack over the real routes.
 *
 * `/__e2e/requests` answers how many times the server actually received a given write. "The queue synced
 * exactly once" is a claim about the server, so it is measured there instead of inferred from the UI.
 */

const PORT = Number(process.env['E2E_PORT'] ?? 4173)
const DIST = path.resolve(process.cwd(), 'dist')

interface LoggedRequest {
  method: string
  path: string
  idempotencyKey: string | null
  status: number
}

const requests: LoggedRequest[] = []

const outer = express()

outer.use((req, res, next) => {
  // Captured before the mounted API app rewrites `req.url`: its own logger sees the route-relative path
  // (`/health`), and a test that asks "how many POSTs reached /api/customers" has to be answered with the
  // path the client actually requested.
  const requested = (req.originalUrl ?? req.url).split('?')[0] ?? req.url
  res.on('finish', () => {
    if (requested.startsWith('/api')) {
      const header = req.headers['idempotency-key']
      requests.push({
        method: req.method,
        path: requested,
        idempotencyKey: typeof header === 'string' ? header : null,
        status: res.statusCode,
      })
    }
  })
  next()
})

outer.post('/__e2e/requests/reset', (_req, res) => {
  // One server process serves every browser project, so the log outlives a single test. Clearing it at the
  // start of a test scopes "the server saw this write exactly once" to that test's own traffic.
  requests.length = 0
  res.json({ cleared: true })
})

outer.get('/__e2e/requests', (req, res) => {
  const method = typeof req.query['method'] === 'string' ? req.query['method'] : undefined
  const contains = typeof req.query['contains'] === 'string' ? req.query['contains'] : undefined
  const matched = requests.filter(
    (entry) =>
      (method === undefined || entry.method === method) &&
      (contains === undefined || entry.path.includes(contains)),
  )
  res.json({ count: matched.length, requests: matched })
})

outer.use(express.static(DIST, { index: 'index.html', fallthrough: true }))

outer.use((req, res, next) => {
  if (req.method === 'GET' && !req.path.startsWith('/api') && !req.path.startsWith('/__e2e')) {
    res.sendFile(path.join(DIST, 'index.html'))
    return
  }
  next()
})

const repo = new MemoryRepo()
const context = createServerContext({
  repo,
  sessionSecret: randomBytes(32).toString('hex'),
  devicePepper: randomBytes(32).toString('hex'),
})

outer.use(createApp(context))

const seed = await runSeed(repo, { withDocumentedPins: true })
process.stdout.write(`e2e server: seeded ${String(seed.written)} docs (${String(seed.unchanged)} unchanged)\n`)

outer.listen(PORT, '127.0.0.1', () => {
  process.stdout.write(`e2e server listening on http://127.0.0.1:${String(PORT)}\n`)
})
