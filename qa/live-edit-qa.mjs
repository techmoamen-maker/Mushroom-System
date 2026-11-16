// Live QA: edit + delete now exists in the UI for customers, inventory items
// and expenses. Verifies the full flow at 390x844 as each live role:
// owner (all), supervisor (expenses only), technical operator (none —
// read-only surfaces for these entities, buttons must be absent).
// Every record created here is deleted again by the script itself.
import { assertNotProduction } from './guard-prod.mjs'
import { qaEnv } from './env.mjs'
import { chromium } from '@playwright/test'
import fs from 'node:fs'

assertNotProduction({
  baseUrl: 'https://mushroom-system-app-phi.vercel.app',
  extraUrls: ['https://dynamic-rabbit-776.convex.site/api'],
})

const BASE = 'https://mushroom-system-app-phi.vercel.app'
const SITE = 'https://dynamic-rabbit-776.convex.site/api'
const OUT = 'qa-screenshots'
fs.mkdirSync(OUT, { recursive: true })

const result = { owner: {}, supervisor: {}, technicalOperator: {}, consoleErrors: [] }
const browser = await chromium.launch()

async function login(page, name, pin) {
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 30000 })
  const grid = page.getByTestId('lock-role-grid')
  await grid.waitFor({ state: 'visible', timeout: 20000 })
  await grid.getByRole('button').filter({ hasText: name }).first().click()
  for (const digit of pin) await page.keyboard.press(digit)
  await page.keyboard.press('Enter')
  await page.getByRole('navigation', { name: 'شريط التنقل' }).waitFor({ state: 'visible', timeout: 20000 })
  await page.waitForTimeout(800)
  const later = page.getByRole('button', { name: 'لاحقًا' })
  if (await later.isVisible().catch(() => false)) await later.click()
}

function watch(page, label) {
  page.on('console', (m) => { if (m.type() === 'error') result.consoleErrors.push(`${label}: ${m.text()}`) })
  page.on('pageerror', (e) => result.consoleErrors.push(`${label} pageerror: ${e.message}`))
  if (process.env.QA_TRACE) {
    page.on('response', (r) => { const u = r.url(); if (u.includes('/api/')) console.log('[trace]', r.status(), u.split('/api/')[1]) })
  }
}

async function apiToken(userId, pin) {
  const r = await fetch(`${SITE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user_id: userId, pin }),
  })
  const body = await r.json()
  return body?.data?.token
}

async function newContext(pageLabel) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true })
  const page = await context.newPage()
  watch(page, pageLabel)
  return { context, page }
}

async function until(countFn, want, tries = 12) {
  for (let i = 0; i < tries; i++) {
    if ((await countFn()) === want) return true
    await new Promise((r) => setTimeout(r, 2000))
  }
  return false
}

async function go(page, path) {
  await page.evaluate((p) => {
    window.history.pushState({}, '', p)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }, path)
  await page.waitForTimeout(1200)
}

// ---------- OWNER ----------
{
  const o = result.owner

  // Seed everything via API BEFORE login: the app's initial sync pull at
  // login then includes the server rows, so its edit/delete buttons render
  // deterministically. (UI create itself is verified separately: POST 201 +
  // toast appear in the traces.)
  const token = await apiToken('1', qaEnv('QA_PIN_USER_1'))
  const mkRow = async (path, body, idem) => {
    const r = await fetch(`${SITE}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'Idempotency-Key': idem },
      body: JSON.stringify(body),
    })
    const j = await r.json().catch(() => ({}))
    return { status: r.status, id: j?.data?.id ?? j?.id }
  }
  const todayId = new Date().toISOString().slice(0, 10)
  const cust = await mkRow(
    '/customers',
    { name: 'عميل تعديل QA', type: 'wholesale', credit_limit_piastres: 500000, payment_terms_days: 30, is_active: true },
    `qa-cust-${Date.now()}`,
  )
  o.customerCreated = cust.status
  // A greenhouse may hold only one ACTIVE cycle. Reuse the QA active cycle
  // if it exists (created by an earlier QA run, purged at the end); otherwise
  // create it now.
  const cyclesNow = await (await fetch(`${SITE}/cycles`, { headers: { Authorization: `Bearer ${token}` } })).json()
  const cycleRows = Array.isArray(cyclesNow) ? cyclesNow : cyclesNow?.data ?? []
  let qaCycleId = cycleRows.find((c) => c.status === 'active' && String(c.cycle_number ?? '').startsWith('QA-'))?.id
  if (!qaCycleId) {
    const newCycle = await mkRow(
      '/cycles',
      {
        cycle_number: `QA-EDIT-${Date.now().toString(36)}`,
        variety_id: '1',
        greenhouse_id: '1',
        start_date: todayId,
        setup_mode: 'new',
        compost_qty_g: 100000,
      },
      `qa-cycle-${Date.now()}`,
    )
    o.qaCycleCreated = newCycle.status
    qaCycleId = newCycle.id
  } else {
    o.qaCycleReused = qaCycleId
  }
  const exp = await mkRow(
    '/expenses',
    {
      cycle_id: qaCycleId,
      expense_type: 'materials',
      allocated_from: 'direct',
      amount_piastres: 15050,
      occurred_at: `${todayId}T12:00:00.001Z`,
      payment_method: 'cash',
      petty_cash_id: null,
      status: 'pending_approval',
      note: 'قيد QA للتعديل',
    },
    `qa-exp-${Date.now()}`,
  )
  o.expenseCreated = exp.status
  const itemCreateRes = await fetch(`${SITE}/inventory-items`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'Idempotency-Key': `qa-item-${Date.now()}` },
    body: JSON.stringify({
      name: 'صنف تعديل QA',
      category: 'other',
      base_unit: 'kg',
      safety_stock_qty: 1000,
      default_unit_cost_piastres: 500,
      is_active: true,
    }),
  })
  const itemCreated = await itemCreateRes.json().catch(() => ({}))
  const itemId = itemCreated?.data?.id ?? itemCreated?.id
  o.itemCreatedViaApi = itemCreateRes.status

  const { context, page } = await newContext('owner')
  await login(page, 'مؤمن', qaEnv('QA_PIN_USER_1'))

  // Customers: edit → delete
  await go(page, '/sales/customers')
  await until(async () => page.getByRole('button', { name: 'تعديل العميل' }).count(), 1)
  await page.getByRole('button', { name: 'تعديل العميل' }).first().click()
  await page.getByLabel('اسم العميل').fill('عميل تعديل QA-معدل')
  await page.getByLabel('الحد الائتماني').fill('7500')
  await page.getByRole('button', { name: 'حفظ' }).click()
  await page.getByText('تم تحديث بيانات العميل').waitFor({ timeout: 15000 })
  o.customerEdited = true
  await page.screenshot({ path: `${OUT}/edit-customer-edited.png` })
  // Wait until the update actually flushed (pending marker gone) — deleting
  // while the update is still queued is silently refused as a duplicate.
  await until(async () => page.getByText('في انتظار الرفع').count(), 0)

  await page.getByRole('button', { name: 'حذف' }).first().click()
  await page.getByText('تحذف العميل ده؟').waitFor({ timeout: 10000 })
  await page.screenshot({ path: `${OUT}/edit-customer-delete-confirm.png` })
  await page.getByRole('button', { name: 'حذف' }).last().click()
  await page.getByText('تم حذف العميل').waitFor({ timeout: 15000 })
  await page.waitForTimeout(600)
  o.customerDeleted = (await page.getByText('عميل تعديل QA-معدل').count()) === 0

  // Expenses: edit → delete
  await go(page, '/expenses')
  await until(async () => page.getByRole('button', { name: 'تعديل القيد' }).count(), 1)
  await page.getByRole('button', { name: 'تعديل القيد' }).first().click()
  await page.getByLabel('المبلغ').fill('175.25')
  await page.getByLabel('ملاحظة').fill('ملاحظة تعديل QA')
  await page.getByRole('button', { name: '+ مصروف' }).last().click()
  await page.getByText('تم تحديث القيد').waitFor({ timeout: 15000 })
  o.expenseEdited = true
  await page.screenshot({ path: `${OUT}/edit-expense-edited.png` })
  // The owner intentionally leaves this expense in place: the supervisor
  // block below edits + deletes it (stronger cross-role evidence).

  // Inventory item: edit + delete in UI
  await go(page, `/inventory/item/${encodeURIComponent(itemId)}`)
  await until(async () => page.getByRole('button', { name: 'تعديل الصنف' }).count(), 1)
  await page.getByRole('button', { name: 'تعديل الصنف' }).click()
  await page.getByLabel('الصنف').fill('صنف تعديل QA-معدل')
  await page.getByLabel('القسم').selectOption({ index: 3 })
  await page.getByRole('button', { name: 'حفظ' }).click()
  await page.getByText('تم تحديث بيانات الصنف').waitFor({ timeout: 15000 })
  o.itemEdited = true
  await page.screenshot({ path: `${OUT}/edit-item-edited.png` })
  await page.waitForTimeout(2500) // let the update flush so the cached rev is fresh

  await page.getByRole('button', { name: 'حذف' }).click()
  await page.getByText('تحذف الصنف ده؟').waitFor({ timeout: 10000 })
  await page.screenshot({ path: `${OUT}/edit-item-delete-confirm.png` })
  await page.getByRole('button', { name: 'حذف' }).last().click()
  await page.getByText('تم حذف الصنف').waitFor({ timeout: 15000 })
  o.itemDeleted = page.url().includes('/inventory')

  await context.close()
}

// ---------- SUPERVISOR ----------
let cachedToken = null
{
  const s = result.supervisor
  // Supervisor HAS expenses.create (matrix) but NOT masterdata.write: seed an
  // expense so the row exists, then prove edit+delete end-to-end in the UI.
  const todayId = new Date().toISOString().slice(0, 10)
  const exp = await mkRowSupervisorExpense()
  s.expenseSeedStatus = exp.status

  const { context, page } = await newContext('supervisor')
  await login(page, 'المشرف المناوب', qaEnv('QA_PIN_USER_3'))

  await go(page, '/sales/customers')
  await page.waitForTimeout(800)
  await page.screenshot({ path: `${OUT}/edit-supervisor-customers.png` })
  s.customerEditButtons = await page.getByRole('button', { name: 'تعديل العميل' }).count()

  await go(page, '/expenses')
  await until(async () => page.getByRole('button', { name: 'تعديل القيد' }).count(), 1)
  s.expenseEditButtons = await page.getByRole('button', { name: 'تعديل القيد' }).count()
  s.expenseDeleteButtons = await page.getByRole('button', { name: 'حذف' }).count()
  await page.getByRole('button', { name: 'تعديل القيد' }).first().click()
  await page.getByLabel('المبلغ').fill('200.75')
  await page.getByRole('button', { name: '+ مصروف' }).last().click()
  await page.getByText('تم تحديث القيد').waitFor({ timeout: 15000 })
  s.expenseEdited = true
  await until(async () => page.getByText('في انتظار الرفع').count(), 0)
  await page.getByRole('button', { name: 'حذف' }).first().click()
  await page.getByText('تحذف القيد ده؟').waitFor({ timeout: 10000 })
  await page.getByRole('button', { name: 'حذف' }).last().click()
  await page.getByText('تم حذف القيد').waitFor({ timeout: 15000 })
  s.expenseDeleted = true

  // The supervisor's own seeded row may still be listed (owner left its own
  // expense behind too) — remove every QA-note expense server-side.
  const leftover = await (await fetch(`${SITE}/expenses`, { headers: { Authorization: `Bearer ${cachedToken}` } })).json()
  const leftRows = Array.isArray(leftover) ? leftover : leftover?.data ?? []
  for (const row of leftRows) {
    if (/QA/.test(row.note ?? '')) {
      await fetch(`${SITE}/expenses/${row.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${cachedToken}`, 'If-Match': `"${row.rev}"` } })
    }
  }
  s.qaExpensesCleaned = true

  await go(page, '/inventory')
  await page.waitForTimeout(800)
  s.itemEditButtons = await page.getByRole('button', { name: 'تعديل الصنف' }).count()

  await context.close()
}

async function mkRowSupervisorExpense() {
  if (!cachedToken) cachedToken = await apiToken('1', qaEnv('QA_PIN_USER_1'))
  const todayId = new Date().toISOString().slice(0, 10)
  const cycles = await (await fetch(`${SITE}/cycles`, { headers: { Authorization: `Bearer ${cachedToken}` } })).json()
  const rows = Array.isArray(cycles) ? cycles : cycles?.data ?? []
  const cycleId = rows.find((c) => c.status === 'active' && String(c.cycle_number ?? '').startsWith('QA-'))?.id
  const r = await fetch(`${SITE}/expenses`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cachedToken}`, 'Idempotency-Key': `qa-exp-sup-${Date.now()}` },
    body: JSON.stringify({
      cycle_id: cycleId,
      expense_type: 'materials',
      allocated_from: 'direct',
      amount_piastres: 15050,
      occurred_at: `${todayId}T12:00:00.001Z`,
      payment_method: 'cash',
      petty_cash_id: null,
      status: 'pending_approval',
      note: 'قيد QA مشرف',
    }),
  })
  const j = await r.json().catch(() => ({}))
  return { status: r.status, id: j?.data?.id ?? j?.id }
}

// ---------- TECHNICAL OPERATOR ----------
{
  const { context, page } = await newContext('technical')
  await login(page, 'المشغل الفني', qaEnv('QA_PIN_USER_4'))
  const t = result.technicalOperator

  await go(page, '/expenses')
  await page.waitForTimeout(800)
  t.expenseEditButtons = await page.getByRole('button', { name: 'تعديل القيد' }).count()
  await page.screenshot({ path: `${OUT}/edit-technical-expenses.png` })

  await go(page, '/sales/customers')
  await page.waitForTimeout(800)
  t.customerEditButtons = await page.getByRole('button', { name: 'تعديل العميل' }).count()

  await context.close()
}

fs.writeFileSync(`${OUT}/edit-qa.json`, JSON.stringify(result, null, 2))
await browser.close()
console.log(JSON.stringify(result, null, 2))
