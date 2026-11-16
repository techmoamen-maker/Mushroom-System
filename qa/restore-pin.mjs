// Restore PIN via UI change-pin flow — PINs read from .env.qa (gitignored).
import { assertNotProduction } from './guard-prod.mjs'
import { qaEnv } from './env.mjs'
import { chromium } from '@playwright/test'

assertNotProduction({ baseUrl: 'https://mushroom-system-app-phi.vercel.app' })

const BASE = 'https://mushroom-system-app-phi.vercel.app'

const browser = await chromium.launch()
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true })
const page = await context.newPage()

await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 30000 })
const grid = page.getByTestId('lock-role-grid')
await grid.waitFor({ state: 'visible', timeout: 20000 })
await grid.getByRole('button').filter({ hasText: 'مؤمن' }).first().click()
for (const digit of qaEnv('QA_PIN_USER_1_NEXT')) await page.keyboard.press(digit)
await page.keyboard.press('Enter')
await page.getByRole('navigation', { name: 'شريط التنقل' }).waitFor({ state: 'visible', timeout: 20000 })
await page.waitForTimeout(800)
const later = page.getByRole('button', { name: 'لاحقًا' })
if (await later.isVisible().catch(() => false)) await later.click()

await page.evaluate(() => { window.history.pushState({}, '', '/change-pin'); window.dispatchEvent(new PopStateEvent('popstate')) })
await page.waitForTimeout(1000)

await page.getByTestId('change-pin-current').fill(qaEnv('QA_PIN_USER_1_NEXT'))
await page.getByTestId('change-pin-next').fill(qaEnv('QA_PIN_USER_1'))
await page.getByTestId('change-pin-confirm').fill(qaEnv('QA_PIN_USER_1'))
await page.getByRole('button', { name: 'حفظ الـ PIN الجديد' }).click()
await page.waitForTimeout(2000)
console.log('main text:', (await page.locator('main').innerText().catch(() => '')).slice(0, 300))

await browser.close()
