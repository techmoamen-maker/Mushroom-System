// Live QA: edit + delete now exists in the UI for customers, inventory items
// and expenses. Verifies the full flow at 390x844 as each live role:
// owner (all), supervisor (expenses only), technical operator (none —
// read-only surfaces for these entities, buttons must be absent).
// Every record created here is deleted again by the script itself.
import { chromium } from '@playwright/test'
import fs from 'node:fs'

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

async function go(page, path) {
  await page.evaluate((p) => {
    window.history.pushState({}, '', p)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }, path)
  await page.waitForTimeout(1200)
}

// ---------- OWNER ----------
{
  const { context, page } = await newContext('owner')
  await login(page, 'مؤمن', '[PIN_USER_1_redacted]')
  const o = result.owner

  // Customers: create → edit → delete
  await go(page, '/sales/customers')
  await page.getByRole('button', { name: '+ عميل' }).click()
  await page.getByLabel('اسم العميل').fill('عميل تعديل QA')
  await page.getByLabel('نوع العميل').selectOption({ index: 1 })
  await page.getByLabel('الحد الائتماني').fill('5000')
  await page.getByLabel('مدة السداد بالأيام').fill('30')
  await page.getByRole('button', { name: 'حفظ' }).click()
  await page.getByText('تم تسجيل العميل').waitFor({ timeout: 15000 })
  o.customerCreated = true
  await page.screenshot({ path: `${OUT}/edit-customer-created.png` })
  // The create lands as a local optimistic row first; the server row appears
  // after the flush+pull, and only it offers edit/delete (rev-less local rows
  // never do). Wait until exactly one edit button is on screen.
  await page.waitForFunction(() => document.querySelectorAll('button').length > 0 && [...document.querySelectorAll('button')].filter((b) => b.textContent?.includes('تعديل العميل')).length === 1, null, { timeout: 20000 }).catch(() => {})
  await page.waitForTimeout(1500)

  await page.getByRole('button', { name: 'تعديل العميل' }).first().click()
  await page.getByLabel('اسم العميل').fill('عميل تعديل QA-معدل')
  await page.getByLabel('الحد الائتماني').fill('7500')
  await page.getByRole('button', { name: 'حفظ' }).click()
  await page.getByText('تم تحديث بيانات العميل').waitFor({ timeout: 15000 })
  o.customerEdited = true
  await page.screenshot({ path: `${OUT}/edit-customer-edited.png` })
  await page.waitForTimeout(2500) // let the update flush so `rev` is server-fresh for the delete

  await page.getByRole('button', { name: 'حذف' }).first().click()
  await page.getByText('تحذف العميل ده؟').waitFor({ timeout: 10000 })
  await page.screenshot({ path: `${OUT}/edit-customer-delete-confirm.png` })
  await page.getByRole('button', { name: 'حذف' }).last().click()
  await page.getByText('تم حذف العميل').waitFor({ timeout: 15000 })
  await page.waitForTimeout(600)
  o.customerDeleted = (await page.getByText('عميل تعديل QA-معدل').count()) === 0

  // Expenses: create (on real cycle 4) → edit → delete
  await go(page, '/expenses')
  await page.getByRole('button', { name: '+ مصروف' }).click()
  await page.getByRole('button', { name: 'مواد خام' }).first().click()
  const cycleSelect = page.getByLabel('الدورة')
  await cycleSelect.waitFor({ timeout: 15000 })
  await cycleSelect.selectOption({ index: 1 })
  await page.getByLabel('المبلغ').fill('150.50')
  await page.getByRole('button', { name: 'نقدي' }).first().click()
  await page.getByRole('button', { name: '+ مصروف' }).last().click()
  await page.getByText('تم تسجيل المصروف').waitFor({ timeout: 15000 })
  o.expenseCreated = true
  await page.waitForTimeout(2500)

  await page.getByRole('button', { name: 'تعديل القيد' }).first().click()
  await page.getByLabel('المبلغ').fill('175.25')
  await page.getByLabel('ملاحظة').fill('ملاحظة تعديل QA')
  await page.getByRole('button', { name: '+ مصروف' }).last().click()
  await page.getByText('تم تحديث القيد').waitFor({ timeout: 15000 })
  o.expenseEdited = true
  await page.screenshot({ path: `${OUT}/edit-expense-edited.png` })
  await page.waitForTimeout(2500)

  await page.getByRole('button', { name: 'حذف' }).first().click()
  await page.getByText('تحذف القيد ده؟').waitFor({ timeout: 10000 })
  await page.getByRole('button', { name: 'حذف' }).last().click()
  await page.getByText('تم حذف القيد').waitFor({ timeout: 15000 })
  o.expenseDeleted = true

  // Inventory item: create via API, edit + delete in UI
  const token = await apiToken('1', '[PIN_USER_1_redacted]')
  const createRes = await fetch(`${SITE}/inventory-items`, {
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
  const created = await createRes.json().catch(() => ({}))
  const itemId = created?.data?.id ?? created?.id
  o.itemCreatedViaApi = createRes.status
  await go(page, `/inventory/item/${encodeURIComponent(itemId)}`)
  await page.getByRole('button', { name: 'تعديل الصنف' }).click()
  await page.getByLabel('الصنف').fill('صنف تعديل QA-معدل')
  await page.getByLabel('القسم').selectOption({ index: 3 })
  await page.getByRole('button', { name: 'حفظ' }).click()
  await page.getByText('تم تحديث بيانات الصنف').waitFor({ timeout: 15000 })
  o.itemEdited = true
  await page.screenshot({ path: `${OUT}/edit-item-edited.png` })

  await page.getByRole('button', { name: 'حذف' }).click()
  await page.getByText('تحذف الصنف ده؟').waitFor({ timeout: 10000 })
  await page.screenshot({ path: `${OUT}/edit-item-delete-confirm.png` })
  await page.getByRole('button', { name: 'حذف' }).last().click()
  await page.getByText('تم حذف الصنف').waitFor({ timeout: 15000 })
  o.itemDeleted = page.url().includes('/inventory')

  await context.close()
}

// ---------- SUPERVISOR ----------
{
  const { context, page } = await newContext('supervisor')
  await login(page, 'المشرف المناوب', '[PIN_USER_3_redacted]')
  const s = result.supervisor

  await go(page, '/sales/customers')
  await page.waitForTimeout(800)
  await page.screenshot({ path: `${OUT}/edit-supervisor-customers.png` })
  s.customerEditButtons = await page.getByRole('button', { name: 'تعديل العميل' }).count()

  await go(page, '/expenses')
  await page.waitForTimeout(800)
  s.expenseEditButtons = await page.getByRole('button', { name: 'تعديل القيد' }).count()
  s.expenseDeleteButtons = await page.getByRole('button', { name: 'حذف' }).count()

  await go(page, '/inventory')
  await page.waitForTimeout(800)
  s.itemEditButtons = await page.getByRole('button', { name: 'تعديل الصنف' }).count()

  await context.close()
}

// ---------- TECHNICAL OPERATOR ----------
{
  const { context, page } = await newContext('technical')
  await login(page, 'المشغل الفني', '[PIN_USER_4_redacted]')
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
