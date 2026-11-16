import { assertNotProduction } from './guard-prod.mjs'
import { chromium } from '@playwright/test'
import fs from 'node:fs'
import { qaEnv } from './env.mjs'

assertNotProduction({ baseUrl: 'https://mushroom-system-app-phi.vercel.app' })

const BASE = 'https://mushroom-system-app-phi.vercel.app'
fs.mkdirSync('qa-screenshots', { recursive: true })
const browser = await chromium.launch()
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true })
const page = await context.newPage()
const errors = []
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()) })
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))
page.on('requestfailed', (r) => errors.push('requestfailed: ' + r.url() + ' ' + r.failure()?.errorText))

await page.goto(BASE, { waitUntil: 'networkidle' })
await page.screenshot({ path: 'qa-screenshots/live-login.png', fullPage: true })
console.log('title:', await page.title())
console.log('role buttons:', await page.getByTestId('lock-role-grid').getByRole('button').allTextContents())
await page.getByTestId('lock-role-grid').getByRole('button').filter({ hasText: 'مؤمن' }).click()
for (const d of qaEnv('QA_PIN_USER_1')) await page.keyboard.press(d)
await page.keyboard.press('Enter')
await page.waitForTimeout(6000)
await page.screenshot({ path: 'qa-screenshots/live-owner-home.png', fullPage: true })
console.log('url:', page.url())
console.log('body text head:', (await page.getByRole('main').innerText()).slice(0, 500))
console.log('prompt later visible:', await page.getByRole('button', { name: 'لاحقًا' }).isVisible().catch(() => false))
if (await page.getByRole('button', { name: 'لاحقًا' }).isVisible().catch(() => false)) await page.getByRole('button', { name: 'لاحقًا' }).click()
await page.screenshot({ path: 'qa-screenshots/live-owner-home-dismissed.png', fullPage: true })
console.log('nav:', await page.getByRole('navigation', { name: 'شريط التنقل' }).innerText())
console.log('errors:', JSON.stringify(errors, null, 2))
await browser.close()
