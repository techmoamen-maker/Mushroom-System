// Removes QA-tagged test records left in production by the live QA scripts.
// Read-only fallback is NOT used: this script deletes by design. The closed QA
// cycle stays: the server forbids cycle deletion (remove: null), by design.
import { assertNotProduction } from './guard-prod.mjs'
import { qaEnv } from './env.mjs'

// Refuse to run against production Convex unless --force-production is passed.
assertNotProduction({ baseUrl: 'https://dynamic-rabbit-776.convex.site/api' })

const SITE = 'https://dynamic-rabbit-776.convex.site/api'
const QA = /QA|اختبار|مؤقت|قفل QA/

async function login() {
  const r = await fetch(`${SITE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user_id: '1', pin: qaEnv('QA_PIN_USER_1') }),
  })
  const body = await r.json()
  if (!r.ok) throw new Error(`login failed: ${r.status} ${JSON.stringify(body)}`)
  return body?.data?.token ?? body.token ?? body.session?.token ?? body.session_token
}

async function call(token, method, path, body) {
  const r = await fetch(`${SITE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...(body ? { 'Idempotency-Key': `cleanup-${Date.now()}-${Math.random()}` } : {}),
      ...(method === 'DELETE' ? { 'If-Match': '1' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await r.text()
  let json = null
  try { json = JSON.parse(text) } catch {}
  return { status: r.status, json, text: text.slice(0, 200) }
}

const token = await login()
console.log('logged in as owner')

async function list(path) {
  const { status, json } = await call(token, 'GET', path)
  if (status !== 200) throw new Error(`GET ${path} -> ${status}`)
  const rows = Array.isArray(json) ? json : json?.data ?? json?.items ?? json?.docs ?? []
  return rows
}

function isQA(row) {
  return QA.test(String(row.name ?? '')) || QA.test(String(row.code ?? ''))
}

async function purge(path, label) {
  const rows = await list(path)
  for (const row of rows) {
    if (!isQA(row)) continue
    const res = await call(token, 'DELETE', `${path}/${row.id ?? row._id}`)
    console.log(`${label} ${row.id ?? row._id} (${row.name ?? row.code}) -> ${res.status} ${res.text.slice(0, 80)}`)
  }
}

// Users first: keep the 4 real accounts, delete QA ones.
for (const row of await list('/users')) {
  if (!isQA(row)) continue
  const res = await call(token, 'DELETE', `/users/${row.id ?? row._id}`)
  console.log(`user ${row.id ?? row._id} (${row.name}) -> ${res.status}`)
}

await purge('/greenhouses', 'greenhouse')
await purge('/employees', 'employee')
await purge('/customers', 'customer')
await purge('/inventory-items', 'inventory-item')

// QA expense + invoice (issued invoice deletes as void, by design).
for (const row of await list('/expenses')) {
  const res = await call(token, 'DELETE', `/expenses/${row.id ?? row._id}`)
  console.log(`expense ${row.id ?? row._id} -> ${res.status}`)
}
for (const row of await list('/invoices')) {
  const res = await call(token, 'DELETE', `/invoices/${row.id ?? row._id}`)
  console.log(`invoice ${row.id ?? row._id} -> ${res.status} ${res.text.slice(0, 80)}`)
}

// Remaining counts
for (const p of ['/users', '/greenhouses', '/employees', '/customers', '/inventory-items', '/cycles']) {
  const rows = await list(p)
  console.log(`${p}: ${rows.length}`)
}
console.log('done')
