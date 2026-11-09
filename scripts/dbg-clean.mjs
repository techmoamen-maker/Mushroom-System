// One-off cleanup of QA customers left by aborted edit-QA runs.
const SITE = 'https://dynamic-rabbit-776.convex.site/api'
const r = await fetch(`${SITE}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ user_id: '1', pin: '[PIN_USER_1_redacted]' }) })
const token = (await r.json())?.data?.token
const listRes = await fetch(`${SITE}/customers`, { headers: { Authorization: `Bearer ${token}` } })
const list = await listRes.json()
const rows = Array.isArray(list) ? list : list?.data ?? []
for (const row of rows) {
  if (/QA/.test(row.name ?? '')) {
    const d = await fetch(`${SITE}/customers/${row.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}`, 'If-Match': `"${row.rev}"` } })
    console.log('delete', row.id, row.name, '->', d.status)
  }
}
const done = await (await fetch(`${SITE}/customers`, { headers: { Authorization: `Bearer ${token}` } })).json()
const remain = Array.isArray(done) ? done : done?.data ?? []
console.log('customers left:', remain.length)
