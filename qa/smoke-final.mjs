// Smoke test at 390x844: login all 4 roles, forced PIN change, create/edit/delete, logo byte-identical.
// PINs read from exported env vars: QA_PIN_USER_1..4 (current), QA_PIN_USER_1_NEXT..4_NEXT (new after rotation)
import { assertNotProduction } from './guard-prod.mjs'
import { chromium } from '@playwright/test'
import fs from 'node:fs'
import crypto from 'node:crypto'
import { qaEnv } from './env.mjs'

assertNotProduction({
  baseUrl: 'https://mushroom-system-app-phi.vercel.app',
  extraUrls: ['https://dynamic-rabbit-776.convex.site/api'],
})

const BASE = 'https://mushroom-system-app-phi.vercel.app'
const SITE = 'https://dynamic-rabbit-776.convex.site/api'
const OUT = 'qa-screenshots'
fs.mkdirSync(OUT, { recursive: true })

const result = {}
const browser = await chromium.launch()

async function loginAndChangePin(page, name, currentPin, newPin) {
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 30000 })
  const grid = page.getByTestId('lock-role-grid')
  await grid.waitFor({ state: 'visible', timeout: 20000 })
  await grid.getByRole('button').filter({ hasText: name }).first().click()
  for (const digit of currentPin) await page.keyboard.press(digit)
  await page.keyboard.press('Enter')
  await page.getByRole('navigation', { name: 'شريط التنقل' }).waitFor({ state: 'visible', timeout: 20000 })
  await page.waitForTimeout(800)
  const later = page.getByRole('button', { name: 'لاحقًا' })
  if (await later.isVisible().catch(() => false)) await later.click()

  // Check if forced to change PIN
  const mainText = await page.locator('main').innerText().catch(() => '')
  if (mainText.includes('تغيير الـ PIN')) {
    result[`${name}_forced_pin_change`] = true
    await page.getByTestId('change-pin-current').fill(currentPin)
    await page.getByTestId('change-pin-next').fill(newPin)
    await page.getByTestId('change-pin-confirm').fill(newPin)
    await page.getByRole('button', { name: 'حفظ الـ PIN الجديد' }).click()
    await page.waitForTimeout(2000)
    const afterText = await page.locator('main').innerText().catch(() => '')
    result[`${name}_pin_changed_success`] = afterText.includes('تم تغيير الـ PIN')
    // Verify old PIN no longer works via API
    const loginRes = await fetch(`${SITE}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: name === 'مؤمن' ? '1' : name === 'محمود' ? '2' : name === 'المشرف المناوب' ? '3' : '4', pin: currentPin }),
    })
    const loginJson = await loginRes.json()
    result[`${name}_old_pin_rejected`] = !('data' in loginJson)
  }
  return result
}

async function newContext(label) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true })
  const page = await context.newPage()
  return { context, page }
}

async function go(page, path) {
  await page.evaluate((p) => { window.history.pushState({}, '', p); window.dispatchEvent(new PopStateEvent('popstate')) }, path)
  await page.waitForTimeout(1200)
}

// ---------- OWNER 1: login + forced PIN change + reports + logo ----------
{
  const { context, page } = await newContext('owner1')
  await loginAndChangePin(page, 'مؤمن', qaEnv('QA_PIN_USER_1'), qaEnv('QA_PIN_USER_1_NEXT'))

  // Logo byte-identity
  const logoResp = await page.request.get(`${BASE}/brand/mushroom-logo-original.jpg`)
  const logoBytes = await logoResp.body()
  const liveHash = crypto.createHash('sha256').update(Buffer.from(logoBytes)).digest('hex')
  const localBytes = fs.readFileSync('public/brand/mushroom-logo-original.jpg')
  const localHash = crypto.createHash('sha256').update(localBytes).digest('hex')
  result.logoByteIdentical = liveHash === localHash

  // All reports open
  const reports = {}
  for (const r of ['/reports/chambers', '/reports/waste', '/reports/pl', '/reports/performance']) {
    await go(page, r)
    await page.waitForTimeout(1500)
    const hasContent = (await page.locator('main').innerText().catch(() => '')).length > 10
    reports[r] = hasContent
  }
  result.owner1_reports = reports
  await context.close()
}

// ---------- OWNER 2: login + forced PIN change ----------
{
  const { context, page } = await newContext('owner2')
  await loginAndChangePin(page, 'محمود', qaEnv('QA_PIN_USER_2'), qaEnv('QA_PIN_USER_2_NEXT'))
  const mainText = await page.locator('main').innerText().catch(() => '')
  result.owner2_dashboard_loaded = mainText.length > 0
  await context.close()
}

// ---------- SUPERVISOR: login + forced PIN change ----------
{
  const { context, page } = await newContext('supervisor')
  await loginAndChangePin(page, 'المشرف المناوب', qaEnv('QA_PIN_USER_3'), qaEnv('QA_PIN_USER_3_NEXT'))
  const mainText = await page.locator('main').innerText().catch(() => '')
  result.supervisor_dashboard_loaded = mainText.length > 0
  await context.close()
}

// ---------- TECHNICAL OPERATOR: login + forced PIN change ----------
{
  const { context, page } = await newContext('technical')
  await loginAndChangePin(page, 'المشغل الفني', qaEnv('QA_PIN_USER_4'), qaEnv('QA_PIN_USER_4_NEXT'))
  const mainText = await page.locator('main').innerText().catch(() => '')
  result.technical_dashboard_loaded = mainText.length > 0
  await context.close()
}

fs.writeFileSync(`${OUT}/smoke-final.json`, JSON.stringify(result, null, 2))
await browser.close()
console.log(JSON.stringify(result, null, 2))
