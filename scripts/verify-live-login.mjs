import { chromium } from '@playwright/test'
import fs from 'node:fs'

const BASE = 'https://mushroom-system-app-phi.vercel.app'
const OUT = 'qa-screenshots'
fs.mkdirSync(OUT, { recursive: true })

const browser = await chromium.launch()
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 1,
  isMobile: true,
  hasTouch: true,
})
const page = await context.newPage()

const errors = []
page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))

console.log('=== Navigating to login screen ===')
await page.goto(BASE, { waitUntil: 'networkidle', timeout: 30000 })
await page.screenshot({ path: `${OUT}/login-390x844.png`, fullPage: true })

console.log('=== Role grid buttons ===')
const grid = page.getByTestId('lock-role-grid')
await grid.waitFor({ state: 'visible', timeout: 20000 })
const buttons = await grid.getByRole('button').all()
const buttonTexts = []
for (const btn of buttons) {
  const text = await btn.innerText()
  buttonTexts.push(text)
  console.log(`  - ${text}`)
}

console.log(`\nTotal buttons: ${buttonTexts.length}`)
console.log(`Button texts: ${JSON.stringify(buttonTexts)}`)

// Check for QA-related button text
const qaButtons = buttonTexts.filter(t => /QA|اختبار|مؤقت|قفل/.test(t))
console.log(`\nQA-related buttons: ${qaButtons.length} (${JSON.stringify(qaButtons)})`)

// Check for real account buttons
const realButtons = buttonTexts.filter(t => /مؤمن|محمود|مشرف|مشغل/.test(t))
console.log(`Real account buttons: ${realButtons.length} (${JSON.stringify(realButtons)})`)

// Check API: try to access a disabled user's data
console.log('\n=== API check: disabled user login attempt ===')
const disabledLogin = await fetch(`${BASE.replace('https://mushroom-system-app-phi.vercel.app', 'https://dynamic-rabbit-776.convex.site')}/api/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ user_id: '5', pin: '0000' }),
})
const disabledBody = await disabledLogin.json()
console.log(`Disabled user (id=5) login with wrong PIN: ${disabledLogin.status} ${JSON.stringify(disabledBody).slice(0, 200)}`)

// Check API: try to list users (should not leak disabled usernames)
console.log('\n=== API check: user list (should not leak disabled accounts) ===')
// Try the public user list endpoint without auth
const userList = await fetch(`${BASE.replace('https://mushroom-system-app-phi.vercel.app', 'https://dynamic-rabbit-776.convex.site')}/api/users`, {
  headers: { accept: 'application/json' },
})
console.log(`User list without auth: ${userList.status}`)

await page.screenshot({ path: `${OUT}/login-grid-visible.png`, fullPage: true })
await browser.close()

console.log('\n=== VERIFICATION COMPLETE ===')
console.log(`Real account buttons: ${realButtons.length} (expected 4)`)
console.log(`QA buttons on login: ${qaButtons.length} (expected 0)`)
console.log(`Errors: ${errors.length}`)
