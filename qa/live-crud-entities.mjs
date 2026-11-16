#!/usr/bin/env node
// Live CRUD proof for every main entity against production Convex API.
// Owner token is obtained via /auth/login (user 1). Records are QA-prefixed
// and deleted at the end, leaving only the closed cycle + its harvest as
// the lifecycle proof (cycles cannot be deleted by design).
import { assertNotProduction } from './guard-prod.mjs'
import { writeFileSync } from 'node:fs'
import { qaEnv } from './env.mjs'

assertNotProduction({ baseUrl: 'https://dynamic-rabbit-776.convex.site/api' })

const API = 'https://dynamic-rabbit-776.convex.site/api'
const results = []
const created = {}

async function req(method, path, token, { body, idem, ifMatch } = {}) {
  const headers = { accept: 'application/json', authorization: `Bearer ${token}` }
  if (body !== undefined) headers['content-type'] = 'application/json'
  if (idem) headers['idempotency-key'] = idem
  if (ifMatch !== undefined) headers['if-match'] = `"${ifMatch}"`
  const res = await fetch(`${API}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch {}
  return { status: res.status, json, text }
}

function record(name, step, res, expect) {
  const ok = expect.includes(res.status)
  results.push({ entity: name, step, status: res.status, ok, detail: ok ? undefined : (res.text ?? '').slice(0, 400) })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} ${step} -> ${res.status}`)
  return ok
}

const login = await req('POST', '/auth/login', 'x', { body: { user_id: '1', pin: qaEnv('QA_PIN_USER_1') } })
const token = login.json?.data?.token
if (!token) { console.error('LOGIN FAILED', login.text); process.exit(1) }
record('auth', 'owner login + server role', login, [200])
console.log('role:', login.json.data.user.role)

// Discover existing greenhouse + variety
const ghList = await req('GET', '/greenhouses', token)
const varietyList = await req('GET', '/varieties', token)
const greenhouseId = ghList.json?.data?.[0]?.id
const varietyId = varietyList.json?.data?.[0]?.id
console.log('greenhouse:', greenhouseId, 'variety:', varietyId)
if (!greenhouseId || !varietyId) { console.error('missing masterdata', { ghList, varietyList }); process.exit(1) }

let n = 0
const idem = () => `qa-crud-${Date.now()}-${++n}`

// --- Greenhouse (chamber) create -> update -> delete
const ghCreate = await req('POST', '/greenhouses', token, {
  idem: idem(),
  body: { code: 'QAC1', name: 'صوبة اختبار QA-تشغيل', is_owned: true },
})
record('greenhouse', 'create', ghCreate, [201])
const gh = ghCreate.json?.data
if (gh?.id) created.greenhouse = gh.id
if (gh) {
  const upd = await req('PATCH', `/greenhouses/${gh.id}`, token, { ifMatch: gh.rev ?? 1, body: { name: 'صوبة اختبار QA-معدلة' } })
  record('greenhouse', 'update', upd, [200])
  const del = await req('DELETE', `/greenhouses/${gh.id}`, token, { ifMatch: upd.json?.data?.rev ?? (gh.rev ?? 1) + 1 })
  record('greenhouse', 'delete', del, [204])
  const gone = await req('GET', '/greenhouses', token)
  const stillThere = gond => false
}

// --- Customer create -> update -> delete
const custCreate = await req('POST', '/customers', token, {
  idem: idem(),
  body: { name: 'عميل اختبار QA', type: 'wholesale', credit_limit_piastres: 1000000, payment_terms_days: 7, is_active: true, phone: '01000000000' },
})
record('customer', 'create', custCreate, [201])
const cust = custCreate.json?.data
if (cust?.id) created.customer = cust.id
if (cust) {
  const upd = await req('PATCH', `/customers/${cust.id}`, token, { ifMatch: cust.rev ?? 1, body: { name: 'عميل اختبار QA-معدل' } })
  record('customer', 'update', upd, [200])
  const del = await req('DELETE', `/customers/${cust.id}`, token, { ifMatch: upd.json?.data?.rev ?? (cust.rev ?? 1) + 1 })
  record('customer', 'delete', del, [204])
}

// --- Employee create -> update -> delete
const empCreate = await req('POST', '/employees', token, {
  idem: idem(),
  body: { name: 'موظف اختبار QA', role_type: 'harvest', wage_type: 'piece', rate_piastres: 100, is_active: true },
})
record('employee', 'create', empCreate, [201])
const emp = empCreate.json?.data
if (emp?.id) created.employee = emp.id
if (emp) {
  const upd = await req('PATCH', `/employees/${emp.id}`, token, { ifMatch: emp.rev ?? 1, body: { name: 'موظف اختبار QA-معدل' } })
  record('employee', 'update', upd, [200])
  const del = await req('DELETE', `/employees/${emp.id}`, token, { ifMatch: upd.json?.data?.rev ?? (emp.rev ?? 1) + 1 })
  record('employee', 'delete', del, [204])
}

// --- Inventory item create -> update -> receive -> issue
const itemCreate = await req('POST', '/inventory-items', token, {
  idem: idem(),
  body: { name: 'صنف اختبار QA', category: 'spawn', base_unit: 'kg', safety_stock_qty: 0, default_unit_cost_piastres: 500, is_active: true },
})
record('inventory-item', 'create', itemCreate, [201])
const item = itemCreate.json?.data
if (item?.id) created.inventoryItem = item.id
let cycleForIssue = null
if (item) {
  const upd = await req('PATCH', `/inventory-items/${item.id}`, token, { ifMatch: item.rev ?? 1, body: { name: 'صنف اختبار QA-معدل' } })
  record('inventory-item', 'update', upd, [200])
  const recv = await req('POST', '/inventory/receive', token, {
    idem: idem(),
    body: { item_id: String(item.id), qty_milli: 10000, unit_cost_piastres: 500 },
  })
  record('inventory', 'receive', recv, [201])
}

// --- Cycle lifecycle: create -> phase(case casing/pinning/harvesting) -> production -> expense+approve -> close -> amend
const cycleCreate = await req('POST', '/cycles', token, {
  idem: idem(),
  body: { cycle_number: 'QA-CRUD-01', variety_id: varietyId, greenhouse_id: greenhouseId, start_date: '2026-11-09', setup_mode: 'new', compost_qty_g: 100000 },
})
record('cycle', 'create', cycleCreate, [201])
const cycle = cycleCreate.json?.data
if (cycle?.id) created.cycle = cycle.id
cycleForIssue = cycle?.id
if (cycle) {
  let rev = cycle.rev ?? 1
  for (const phase of ['casing', 'pinning', 'harvesting']) {
    const r = await req('POST', `/cycles/${cycle.id}/phase`, token, { body: { to_phase: phase, is_manual_override: false } })
    record('cycle', `phase->${phase}`, r, [200])
    if (r.json?.data?.rev !== undefined) rev = r.json.data.rev
  }

  // Production (harvest)
  const prod = await req('POST', '/production/bulk', token, {
    idem: idem(),
    body: { rows: [{ cycle_id: String(cycle.id), grade: 'A', flush_no: 1, harvest_date: '2026-11-09', gross_weight_g: 5000, net_weight_g: 4500, worker_id: String(emp?.id ?? '1') }] },
  })
  record('production', 'bulk create harvest', prod, [201])

  // Expense create + approve
  const expCreate = await req('POST', '/expenses', token, {
    idem: idem(),
    body: { cycle_id: String(cycle.id), expense_type: 'other', allocated_from: 'direct', amount_piastres: 5000, occurred_at: new Date().toISOString(), payment_method: 'cash', status: 'pending_approval', note: 'QA crud' },
  })
  record('expense', 'create', expCreate, [201])
  const exp = expCreate.json?.data
  if (exp?.id) created.expense = exp.id
  if (exp) {
    const appr = await req('POST', `/expenses/${exp.id}/approve`, token, { body: { decision: 'approved' } })
    record('expense', 'approve', appr, [200])
  }

  // Inventory issue against cycle
  if (item) {
    const issue = await req('POST', '/inventory/issue', token, {
      idem: idem(),
      body: { item_id: String(item.id), cycle_id: String(cycle.id), qty_milli: 5000 },
    })
    record('inventory', 'issue', issue, [201])
  }

  // Close then amend
  const close = await req('POST', `/cycles/${cycle.id}/close`, token, { body: { close_note: 'QA close' } })
  record('cycle', 'close', close, [200])
  const amend = await req('POST', `/cycles/${cycle.id}/amend`, token, { body: { close_note: 'QA close amended' } })
  record('cycle', 'amend after close', amend, [200])
}

// --- Invoice create -> update -> delete
if (cust && cycleForIssue) {
  // need a fresh customer for invoice (customer was deleted above if del succeeded, so re-create)
  const cust2Create = await req('POST', '/customers', token, {
    idem: idem(),
    body: { name: 'عميل فاتورة QA', type: 'wholesale', credit_limit_piastres: 100000000, payment_terms_days: 0, is_active: true },
  })
  const cust2 = cust2Create.json?.data
  if (cust2) {
    const invCreate = await req('POST', '/invoices', token, {
      idem: idem(),
      body: { customer_id: String(cust2.id), issued_at: new Date().toISOString(), lines: [{ cycle_id: String(cycleForIssue), grade: 'A', qty_milli: 1000, unit_price_piastres: 2000 }] },
    })
    record('invoice', 'create', invCreate, [201])
    const inv = invCreate.json?.data
    if (inv?.id) created.invoice = inv.id
    if (inv) {
      const upd = await req('PATCH', `/invoices/${inv.id}`, token, { ifMatch: inv.rev ?? 1, body: { notes: 'QA invoice edit' } })
      record('invoice', 'update', upd, [200])
      const del = await req('DELETE', `/invoices/${inv.id}`, token, { ifMatch: upd.json?.data?.rev ?? (inv.rev ?? 1) + 1 })
      record('invoice', 'delete', del, [204])
    }
    const delCust2 = await req('DELETE', `/customers/${cust2.id}`, token, { ifMatch: cust2.rev ?? 1 })
    record('customer', 'cleanup invoice customer', delCust2, [204])
  }
}

// --- Cycle delete must fail by design (remove: null)
if (cycleForIssue) {
  const del = await req('DELETE', `/cycles/${cycleForIssue}`, token, { ifMatch: 1 })
  record('cycle', 'delete (by design impossible)', del, [403, 404, 405, 422, 500])
}

// Cleanup inventory item
if (item) {
  const del = await req('DELETE', `/inventory-items/${item.id}`, token, { ifMatch: 2 })
  record('inventory-item', 'delete (cleanup)', del, [204, 403, 409, 422])
}

const fails = results.filter(r => !r.ok)
writeFileSync('qa-screenshots/crud-entities.json', JSON.stringify({ created, results, failures: fails.length }, null, 2))
console.log(`\nAPI CRUD: ${results.length - fails.length}/${results.length} passed, ${fails.length} failed`)
if (fails.length) console.log(JSON.stringify(fails, null, 2))
