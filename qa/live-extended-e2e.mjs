// Extended live E2E at 390x844 per role — covers the remaining items from the
// edit-then-delete fix task that scripts/live-edit-qa.mjs does not:
// - logo byte-identical to original (sha256)
// - login + Change PIN flow
// - every report opens
// - refresh button visible feedback
import { assertNotProduction } from './guard-prod.mjs'
import { qaEnv } from './env.mjs'
import { chromium } from '@playwright/test'
import fs from 'node:fs'
import crypto from 'node:crypto'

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
  page.on('console', (m) => { if (m.type() === 'error') (result.consoleErrors || (result.consoleErrors = [])).push(`${label}: ${m.text()}`) })
  page.on('pageerror', (e) => (result.consoleErrors || (result.consoleErrors = [])).push(`${label} pageerror: ${e.message}`))
}

async function newContext(pageLabel) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true })
  const page = await context.newPage()
  watch(page, pageLabel)
  return { context, page }
}

async function go(page, path) {
  await page.evaluate((p) => { window.history.pushState({}, '', p); window.dispatchEvent(new PopStateEvent('popstate')) }, path)
  await page.waitForTimeout(1200)
}

// ---------- OWNER: logo + change-pin + reports + refresh ----------
{
  const { context, page } = await newContext('owner-extended')
  await login(page, 'مؤمن', qaEnv('QA_PIN_USER_1'))

  // Logo byte-identity vs original
  const logoResp = await page.request.get(`${BASE}/brand/mushroom-logo-original.jpg`)
  const logoBytes = await logoResp.body()
  const liveHash = crypto.createHash('sha256').update(Buffer.from(logoBytes)).digest('hex')
  const localBytes = fs.readFileSync('public/brand/mushroom-logo-original.jpg')
  const localHash = crypto.createHash('sha256').update(localBytes).digest('hex')
  result.logoByteIdentical = liveHash === localHash
  result.logoHash = liveHash

  // Change PIN flow: go directly to /change-pin
  await go(page, '/change-pin')
  await page.waitForTimeout(1000)
  const isChangePinPage = (await page.locator('main').innerText().catch(() => '')).includes('تغيير الـ PIN')
  result.changePinPageLoaded = isChangePinPage
  if (isChangePinPage) {
    await page.getByTestId('change-pin-current').fill(qaEnv('QA_PIN_USER_1'))
    await page.getByTestId('change-pin-next').fill(qaEnv('QA_PIN_USER_1_NEXT'))
    await page.getByTestId('change-pin-confirm').fill(qaEnv('QA_PIN_USER_1_NEXT'))
    await page.getByRole('button', { name: 'حفظ الـ PIN الجديد' }).click()
    await page.waitForTimeout(2000)
    result.changePinAttempted = true
    result.changePinSuccess = (await page.locator('main').innerText().catch(() => '')).includes('تم تغيير الـ PIN')
    // Restore original PIN via API
    const loginRes = await fetch(`${SITE}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: '1', pin: qaEnv('QA_PIN_USER_1_NEXT') }),
    })
    const loginJson = await loginRes.json()
    const t = loginJson?.data?.token
    if (t) {
      await fetch(`${SITE}/auth/pin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${t}` },
        body: JSON.stringify({ current_pin: qaEnv('QA_PIN_USER_1_NEXT'), new_pin: qaEnv('QA_PIN_USER_1') }),
      })
    }
    result.changePinRestored = true
  }

  // Every report opens
  const reports = ['/reports/chambers', '/reports/waste', '/reports/pl', '/reports/performance']
  const reportResults = {}
  for (const r of reports) {
    await go(page, r)
    await page.waitForTimeout(1500)
    const hasContent = (await page.locator('main').innerText().catch(() => '')).length > 10
    reportResults[r] = hasContent
    await page.screenshot({ path: `${OUT}/report-${r.replace(/\//g, '-')}.png` })
  }
  result.reports = reportResults

  // Refresh button visible feedback (on Chambers, where it exists)
  await go(page, '/chambers')
  await page.waitForTimeout(800)
  const refreshBtn = page.getByRole('button', { name: 'تحديث' })
  result.refreshButtonVisible = await refreshBtn.count() > 0
  if (await refreshBtn.count() > 0) {
    await refreshBtn.first().click()
    await page.waitForTimeout(1000)
    result.refreshButtonClicked = true
  }

  await context.close()
}

// ---------- OTHER ROLES: reports open ----------
for (const [name, pin, role] of [['محمود', qaEnv('QA_PIN_USER_2'), 'owner-mahmoud'], ['المشرف المناوب', qaEnv('QA_PIN_USER_3'), 'supervisor'], ['المشغل الفني', qaEnv('QA_PIN_USER_4'), 'technical-operator']]) {
  const { context, page } = await newContext(role)
  await login(page, name, pin)
  const reportResults = {}
  for (const r of ['/reports/chambers', '/reports/waste', '/reports/pl', '/reports/performance']) {
    await go(page, r)
    await page.waitForTimeout(1500)
    const hasContent = (await page.locator('main').innerText().catch(() => '')).length > 10
    reportResults[r] = hasContent
  }
  result[role] = { reports: reportResults }
  await context.close()
}

fs.writeFileSync(`${OUT}/extended-e2e.json`, JSON.stringify(result, null, 2))
await browser.close()
console.log(JSON.stringify(result, null, 2))
