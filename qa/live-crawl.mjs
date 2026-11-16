import { assertNotProduction } from './guard-prod.mjs'
import { chromium } from '@playwright/test'
import fs from 'node:fs'
import { qaEnv } from './env.mjs'

assertNotProduction({ baseUrl: 'https://mushroom-system-app-phi.vercel.app' })

const BASE = 'https://mushroom-system-app-phi.vercel.app'
const OUT = 'qa-screenshots'
fs.mkdirSync(OUT, { recursive: true })

const errors = []
const browser = await chromium.launch()
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 1,
  isMobile: true,
  hasTouch: true,
})
const page = await context.newPage()
page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
page.on('requestfailed', (r) => errors.push(`requestfailed: ${r.url()} ${r.failure()?.errorText}`))

async function shot(name) {
  await page.waitForTimeout(1200)
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true })
}
async function report(label) {
  const title = await page.locator('h1').first().innerText().catch(() => '(no h1)')
  const main = await page.getByRole('main').innerText().catch(() => '')
  console.log(`\n## ${label} :: ${page.url()} :: h1=${JSON.stringify(title)}`)
  console.log(main.replace(/\n+/g, ' | ').slice(0, 420))
}
async function login(namePart, pin) {
  await page.goto(BASE, { waitUntil: 'networkidle' })
  await page.getByTestId('lock-role-grid').getByRole('button').filter({ hasText: namePart }).click()
  for (const d of pin) await page.keyboard.press(d)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(5000)
  const later = page.getByRole('button', { name: 'لاحقًا' })
  if (await later.isVisible().catch(() => false)) await later.click()
}
async function nav(label) {
  const bar = page.getByRole('navigation', { name: 'شريط التنقل' })
  const direct = bar.getByRole('link', { name: label, exact: true })
  if (await direct.isVisible().catch(() => false)) {
    await direct.click()
    await page.waitForTimeout(800)
    return
  }
  await bar.getByRole('button', { name: 'المزيد' }).click()
  await page.getByRole('dialog', { name: 'قائمة المزيد' }).getByRole('link', { name: label, exact: true }).click()
  await page.waitForTimeout(800)
}
async function home() {
  await page.getByRole('navigation', { name: 'شريط التنقل' }).getByRole('link', { name: 'الرئيسية' }).click()
  await page.waitForTimeout(700)
}
async function inspect(label, name) {
  await report(label)
  await shot(name)
}

await login('مؤمن', qaEnv('QA_PIN_USER_1').split(''))
await inspect('home', 'crawl-home')

await nav('الصوبات')
await inspect('chambers', 'crawl-chambers')
const chamber = page.getByRole('main').getByRole('link').filter({ hasText: 'GH01' }).first()
if (await chamber.isVisible().catch(() => false)) {
  await chamber.click()
  await page.waitForTimeout(1200)
  await inspect('chamber profile', 'crawl-chamber-profile')
}

await nav('التقارير')
await inspect('reports hub', 'crawl-reports')
for (const [buttonIndex, name] of ['pl', 'performance', 'chambers', 'waste'].entries()) {
  await home()
  await nav('التقارير')
  const open = page.getByRole('main').getByRole('link', { name: 'افتح', exact: true }).nth(buttonIndex)
  if (await open.isVisible().catch(() => false)) {
    await open.click()
    await page.waitForTimeout(1500)
    await inspect(`report ${name}`, `crawl-report-${name}`)
  } else {
    console.log(`report ${name} open button missing`)
  }
}

await home()
for (const [label, name] of [
  ['الدورات', 'cycles'],
  ['المبيعات', 'sales'],
  ['المخزن', 'inventory'],
  ['المصاريف', 'expenses'],
  ['المستخدمون', 'users'],
  ['الإعدادات', 'settings'],
  ['امسح الكود', 'scan'],
  ['تشخيص الأمراض', 'ai'],
  ['سطور مرفوضة', 'outbox'],
]) {
  await nav(label)
  await inspect(`${label}`, `crawl-${name}`)
}

await home()
await nav('الدورات')
const newCycle = page.getByRole('link', { name: /دورة جديدة/ })
if (await newCycle.isVisible().catch(() => false)) {
  await newCycle.click()
  await page.waitForTimeout(1000)
  await inspect('cycle new', 'crawl-form-cycle-new')
}

await home()
await nav('المبيعات')
const newInvoice = page.getByRole('link', { name: /فاتورة جديدة|بيع جديد/ })
if (await newInvoice.isVisible().catch(() => false)) {
  await newInvoice.click()
  await page.waitForTimeout(1000)
  await inspect('invoice new', 'crawl-form-invoice')
}
const customers = page.getByRole('link', { name: 'العملاء' })
if (await customers.isVisible().catch(() => false)) {
  await customers.click()
  await page.waitForTimeout(800)
  await inspect('customers', 'crawl-customers')
  const add = page.getByRole('button', { name: /عميل جديد|إضافة/ }).first()
  if (await add.isVisible().catch(() => false)) {
    await add.click()
    await page.waitForTimeout(500)
    await inspect('customer form', 'crawl-form-customer')
  }
}

await home()
await nav('المخزن')
for (const [label, name] of [['استلام', 'receive'], ['صرف', 'issue']]) {
  const link = page.getByRole('link', { name: new RegExp(label) })
  if (await link.isVisible().catch(() => false)) {
    await link.click()
    await page.waitForTimeout(900)
    await inspect(`inventory ${label}`, `crawl-form-inventory-${name}`)
    await home()
    await nav('المخزن')
  }
}

await home()
await nav('المصاريف')
const addExpense = page.getByRole('button', { name: /مصروف جديد|إضافة/ }).first()
if (await addExpense.isVisible().catch(() => false)) {
  await addExpense.click()
  await page.waitForTimeout(500)
  await inspect('expense form', 'crawl-form-expense')
}

console.log('\n## errors')
console.log([...new Set(errors)].join('\n'))
await browser.close()
