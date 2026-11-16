import { assertNotProduction } from './guard-prod.mjs'
import { chromium } from '@playwright/test'
import fs from 'node:fs'
import { qaEnv } from './env.mjs'

assertNotProduction({ baseUrl: 'https://mushroom-system-app-phi.vercel.app' })

const BASE = 'https://mushroom-system-app-phi.vercel.app'
const OUT = 'qa-screenshots'
fs.mkdirSync(OUT, { recursive: true })

const ROLES = [
  { slug: 'owner-momen', name: 'مؤمن', pin: qaEnv('QA_PIN_USER_1'), role: 'owner', forbidden: [] },
  { slug: 'owner-mahmoud', name: 'محمود', pin: qaEnv('QA_PIN_USER_2'), role: 'owner', forbidden: [] },
  { slug: 'supervisor', name: 'المشرف المناوب', pin: qaEnv('QA_PIN_USER_3'), role: 'supervisor', forbidden: ['المستخدمون', 'الإعدادات'] },
  { slug: 'technical-operator', name: 'المشغل الفني', pin: qaEnv('QA_PIN_USER_4'), role: 'harvesting_lead', forbidden: ['المستخدمون', 'الإعدادات', 'المصاريف', 'المبيعات'] },
]

const errors = []
const evidence = []
const browser = await chromium.launch()

function watch(page, label) {
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`${label} console: ${m.text()}`) })
  page.on('pageerror', (e) => errors.push(`${label} pageerror: ${e.message}`))
  page.on('requestfailed', (r) => errors.push(`${label} requestfailed: ${r.url()} ${r.failure()?.errorText}`))
}

async function body(page) {
  return (await page.locator('main').innerText().catch(() => '')).replace(/\n+/g, ' | ')
}

async function login(page, account) {
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 30000 })
  const grid = page.getByTestId('lock-role-grid')
  await grid.waitFor({ state: 'visible', timeout: 20000 })
  await grid.getByRole('button').filter({ hasText: account.name }).first().click()
  for (const digit of account.pin) await page.keyboard.press(digit)
  await page.keyboard.press('Enter')
  await page.getByRole('navigation', { name: 'شريط التنقل' }).waitFor({ state: 'visible', timeout: 20000 })
  await page.waitForTimeout(800)
  const later = page.getByRole('button', { name: 'لاحقًا' })
  const promptShown = await later.isVisible().catch(() => false)
  if (promptShown) await later.click()
  return promptShown
}

for (const account of ROLES) {
  console.log(`\n=== ${account.slug} ===`)
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
    isMobile: true,
    hasTouch: true,
  })
  const page = await context.newPage()
  watch(page, account.slug)
  const record = { role: account.slug, expected: account.role, home: '', nav: [], more: [], promptShown: false, denied: {} }

  const promptShown = await login(page, account)
  record.promptShown = promptShown
  record.urlAfterLogin = page.url()
  record.home = (await body(page)).slice(0, 900)
  record.nav = await page.getByRole('navigation', { name: 'شريط التنقل' }).getByRole('link').allTextContents()
  await page.screenshot({ path: `${OUT}/role-${account.slug}-home.png`, fullPage: true })
  console.log('home:', record.home.slice(0, 180))

  for (const deniedPath of ['/users', '/settings', '/expenses']) {
    // Session is in memory by design, so guard the direct URL inside the SPA instead
    // of reloading (a reload is *supposed* to land on the lock screen).
    if (account.forbidden.length === 0) {
      record.denied[deniedPath] = { skipped: 'owner may access this route' }
      continue
    }
    await page.evaluate((path) => {
      window.history.pushState({}, '', path)
      window.dispatchEvent(new PopStateEvent('popstate'))
    }, deniedPath)
    await page.waitForTimeout(1200)
    const main = await body(page)
    record.denied[deniedPath] = { head: main.slice(0, 260) }
    if (deniedPath === '/users') await page.screenshot({ path: `${OUT}/role-${account.slug}-denied-users.png`, fullPage: true })
    console.log(`guard ${deniedPath}:`, main.slice(0, 150))
  }

  await page.evaluate(() => {
    window.history.pushState({}, '', '/')
    window.dispatchEvent(new PopStateEvent('popstate'))
  })
  await page.waitForTimeout(900)
  await page.getByRole('navigation', { name: 'شريط التنقل' }).getByRole('button', { name: 'المزيد' }).click()
  await page.waitForTimeout(500)
  const sheet = page.getByRole('dialog', { name: 'قائمة المزيد' })
  record.more = (await sheet.innerText()).split('\n').map((line) => line.trim()).filter(Boolean)
  await page.screenshot({ path: `${OUT}/role-${account.slug}-more.png`, fullPage: true })
  for (const label of account.forbidden) {
    record.denied[`more-${label}`] = !(await sheet.getByRole('link', { name: label, exact: true }).isVisible().catch(() => false))
  }
  console.log('more:', record.more.join(' / '))
  console.log('forbidden checks:', JSON.stringify(record.denied, null, 0).slice(0, 500))
  await sheet.getByRole('button', { name: 'قفل التطبيق' }).click()
  await page.waitForTimeout(1200)

  evidence.push(record)
  await context.close()
}

fs.writeFileSync(`${OUT}/role-qa.json`, JSON.stringify({ evidence, errors: [...new Set(errors)] }, null, 2))
console.log('\n=== summary ===')
console.log(JSON.stringify({ evidence, errors: [...new Set(errors)] }, null, 2))
await browser.close()
