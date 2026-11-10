// Restore PIN via UI change-pin flow — PINs read from .env.qa (gitignored).
import dotenv from 'dotenv'
dotenv.config({ path: new URL('../.env.qa', import.meta.url).pathname })
import { chromium } from '@playwright/test'

const BASE = 'https://mushroom-system-app-phi.vercel.app'

const browser = await chromium.launch()
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true })
const page = await context.newPage()

await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 30000 })
const grid = page.getByTestId('lock-role-grid')
await grid.waitFor({ state: 'visible', timeout: 20000 })
await grid.getByRole('button').filter({ hasText: 'مؤمن' }).first().click()
for (const digit of process.env.QA_PIN_USER_1_NEXT) await page.keyboard.press(digit)
await page.keyboard.press('Enter')
await page.getByRole('navigation', { name: 'شريط التنقل' }).waitFor({ state: 'visible', timeout: 20000 })
await page.waitForTimeout(800)
const later = page.getByRole('button', { name: 'لاحقًا' })
if (await later.isVisible().catch(() => false)) await later.click()

await page.evaluate(() => { window.history.pushState({}, '', '/change-pin'); window.dispatchEvent(new PopStateEvent('popstate')) })
await page.waitForTimeout(1000)

await page.getByTestId('change-pin-current').fill(process.env.QA_PIN_USER_1_NEXT)
await page.getByTestId('change-pin-next').fill(process.env.QA_PIN_USER_1)
await page.getByTestId('change-pin-confirm').fill(process.env.QA_PIN_USER_1)
await page.getByRole('button', { name: 'حفظ الـ PIN الجديد' }).click()
await page.waitForTimeout(2000)
console.log('main text:', (await page.locator('main').innerText().catch(() => '')).slice(0, 300))

await browser.close()
