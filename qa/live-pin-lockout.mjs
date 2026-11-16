#!/usr/bin/env node
// PIN lockout proof: create a throwaway user, fail 5 logins, verify
// AUTH_LOCKED, verify correct PIN still locked, then clean up (delete user
// via owner API is not allowed for locked user creation — use the admin
// delete endpoint). User is inactive-cleaned via API if possible.
import { assertNotProduction } from './guard-prod.mjs'
import { writeFileSync } from 'node:fs'
import { qaEnv } from './env.mjs'

assertNotProduction({ baseUrl: 'https://dynamic-rabbit-776.convex.site/api' })

const API = 'https://dynamic-rabbit-776.convex.site/api'
const results = []

async function req(method, path, token, { body } = {}) {
  const headers = { accept: 'application/json' }
  if (token) headers.authorization = `Bearer ${token}`
  if (body !== undefined) headers['content-type'] = 'application/json'
  const res = await fetch(`${API}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch {}
  return { status: res.status, json, text }
}

const login = await req('POST', '/auth/login', null, { body: { user_id: '1', pin: qaEnv('QA_PIN_USER_1') } })
const token = login.json?.data?.token

// Create throwaway user via admin endpoint (POST /api/users)
const create = await req('POST', '/users', token, {
  body: { name: 'مستخدم قفل QA', role: 'storekeeper', pin: qaEnv('QA_PIN_TMP_USER'), color: '1976D2', is_active: true },
})
results.push({ step: 'create throwaway user', status: create.status, ok: create.status === 201 || create.status === 200, detail: create.text.slice(0, 300) })
console.log(results[0].ok ? 'PASS' : 'FAIL', 'create user ->', create.status, create.text.slice(0, 200))
const userId = create.json?.data?.id ?? create.json?.id
if (!userId) { writeFileSync('qa-screenshots/pin-lockout.json', JSON.stringify({ results }, null, 2)); process.exit(0) }

// 5 wrong attempts
for (let i = 1; i <= 5; i++) {
  const r = await req('POST', '/auth/login', null, { body: { user_id: String(userId), pin: '0000' } })
  const locked = r.json?.error?.code === 'AUTH_LOCKED'
  results.push({ step: `wrong attempt ${i}`, status: r.status, code: r.json?.error?.code, locked })
  console.log(`attempt ${i} -> ${r.status} ${r.json?.error?.code}`)
}

// 6th attempt with CORRECT pin must still be locked
const r6 = await req('POST', '/auth/login', null, { body: { user_id: String(userId), pin: '4321' } })
results.push({ step: 'correct pin while locked', status: r6.status, code: r6.json?.error?.code, locked: r6.json?.error?.code === 'AUTH_LOCKED' })
console.log('correct-pin-while-locked ->', r6.status, r6.json?.error?.code)

// Recovery note: lockout is time-based; user stays locked until locked_until.
// Cleanup: delete via owner (works even while locked — admin path).
const users = await req('GET', '/users', token)
const mine = users.json?.data?.find(u => String(u.id) === String(userId))
if (mine) {
  const del = await req('DELETE', `/users/${userId}`, token, { body: undefined })
  results.push({ step: 'delete throwaway (no If-Match test)', status: del.status, detail: del.text.slice(0, 200) })
  console.log('delete ->', del.status)
}

writeFileSync('qa-screenshots/pin-lockout.json', JSON.stringify({ userId, results }, null, 2))
const lockedProof = results.filter(r => r.locked).length
console.log(`\nLOCKOUT: ${lockedProof} locked responses`)
