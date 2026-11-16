#!/usr/bin/env node
// Finish the QA cycle lifecycle left by live-crud-entities.mjs (which created
// cycle + expense pending + issued invoice). Uses the correct server shapes:
// approve decision is 'approve'|'reject'; amend needs {reason, changes[]}.
// Invoice update is drafts-only by design; deleting an issued invoice voids it.
import { assertNotProduction } from './guard-prod.mjs'
import { readFileSync, writeFileSync } from 'node:fs'
import { qaEnv } from './env.mjs'

assertNotProduction({ baseUrl: 'https://dynamic-rabbit-776.convex.site/api' })

const API = 'https://dynamic-rabbit-776.convex.site/api'
const prior = JSON.parse(readFileSync('qa-screenshots/crud-entities.json', 'utf8'))
const { cycle, expense, invoice } = prior.created
const results = []

async function req(method, path, token, { body, ifMatch } = {}) {
  const headers = { accept: 'application/json', authorization: `Bearer ${token}` }
  if (body !== undefined) headers['content-type'] = 'application/json'
  if (ifMatch !== undefined) headers['if-match'] = `"${ifMatch}"`
  const res = await fetch(`${API}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch {}
  return { status: res.status, json, text }
}

function record(name, step, res, expect) {
  const ok = expect.includes(res.status)
  results.push({ entity: name, step, status: res.status, ok, detail: ok ? undefined : (res.text ?? '').slice(0, 400) })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} ${step} -> ${res.status} ${ok ? '' : (res.text ?? '').slice(0, 300)}`)
}

const login = await req('POST', '/auth/login', 'x', { body: { user_id: '1', pin: qaEnv('QA_PIN_USER_1') } })
const token = login.json?.data?.token

// Expense approve (correct vocab)
const appr = await req('POST', `/expenses/${expense}/approve`, token, { body: { decision: 'approve', note: 'QA approve' } })
record('expense', 'approve', appr, [200])

// Draft-doc guard proof: try closing while invoice still issued
const closeBlocked = await req('POST', `/cycles/${cycle}/close`, token, { body: { close_note: 'QA close attempt' } })
record('cycle', 'close blocked by open invoice', closeBlocked, [409])

// Void the issued invoice (its delete semantics)
const invList = await req('GET', '/invoices', token)
const inv = invList.json?.data?.find(i => String(i.id) === String(invoice))
if (inv) {
  const del = await req('DELETE', `/invoices/${inv.id}`, token, { ifMatch: inv.rev ?? 1 })
  record('invoice', 'delete issued -> void', del, [204])
  const invList2 = await req('GET', '/invoices', token)
  const invAfter = invList2.json?.data?.find(i => String(i.id) === String(invoice))
  record('invoice', 'void status confirmed', { status: invAfter?.status === 'void' ? 200 : 404, text: invAfter?.status }, [200])
}

// Now close + amend
const close = await req('POST', `/cycles/${cycle}/close`, token, { body: { close_note: 'QA close' } })
record('cycle', 'close', close, [200])

const amend = await req('POST', `/cycles/${cycle}/amend`, token, {
  body: { reason: 'تصحيح QA بعد الإغلاق', changes: [{ field: 'lot_number', value: 'QA-AMENDED-01' }] },
})
record('cycle', 'amend after close', amend, [200])
if (amend.json?.data?.amended_after_close === true) record('cycle', 'amended flag true', { status: 200, text: 'true' }, [200])
else record('cycle', 'amended flag true', { status: 404, text: JSON.stringify(amend.json?.data) }, [200])

// Reports open (with the now-closed cycle)
for (const r of ['/reports/chambers', '/reports/waste', `/cycles/${cycle}/report/pl`, `/cycles/${cycle}/report/performance`]) {
  const res = await req('GET', r, token)
  record('reports', r, res, [200])
}

writeFileSync('qa-screenshots/crud-finish.json', JSON.stringify({ prior, results }, null, 2))
const fails = results.filter(r => !r.ok)
console.log(`\nFINISH: ${results.length - fails.length}/${results.length} passed`)
