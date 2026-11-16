import { assertNotProduction } from './guard-prod.mjs'
import { chromium } from '@playwright/test'
import fs from 'node:fs'
import { qaEnv } from './env.mjs'

assertNotProduction({ baseUrl: 'https://mushroom-system-app-phi.vercel.app' })

const BASE = 'https://mushroom-system-app-phi.vercel.app'
const OUT = 'qa-screenshots'
fs.mkdirSync(OUT, { recursive: true })
const QA_NAME = 'QA مؤقت'
const QA_PIN = qaEnv('QA_PIN_TMP_USER')
const QA_NEW_PIN = qaEnv('QA_PIN_TMP_USER_NEXT')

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
page.on('requestfailed', (r) => errors.push(`requestfailed: ${r.url()} ${r.failure()?.errorText}`))

async function shot(name) {
  await page.waitForTimeout(500)
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true })
  console.log('shot', name)
}
async function login(name, pin, expectPrompt = null) {
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 30000 })
  const grid = page.getByTestId('lock-role-grid')
  await grid.waitFor({ state: 'visible', timeout: 20000 })
  await grid.getByRole('button').filter({ hasText: name }).first().click()
  for (const digit of pin) await page.keyboard.press(digit)
  await page.keyboard.press('Enter')
  await page.getByRole('navigation', { name: 'شريط التنقل' }).waitFor({ state: 'visible', timeout: 20000 })
  await page.waitForTimeout(700)
  const prompt = await page.getByRole('button', { name: 'لاحقًا' }).isVisible().catch(() => false)
  if (expectPrompt !== null) console.log(`login ${name}: prompt=${prompt} expected=${expectPrompt}`)
  return prompt
}
async function more() {
  await page.getByRole('navigation', { name: 'شريط التنقل' }).getByRole('button', { name: 'المزيد' }).click()
  await page.waitForTimeout(400)
  return page.getByRole('dialog', { name: 'قائمة المزيد' })
}
async function nav(label) {
  const bar = page.getByRole('navigation', { name: 'شريط التنقل' })
  const direct = bar.getByRole('link', { name: label, exact: true })
  if (await direct.isVisible().catch(() => false)) {
    await direct.click()
  } else {
    const sheet = await more()
    await sheet.getByRole('link', { name: label, exact: true }).click()
  }
  await page.waitForTimeout(900)
}
async function logout() {
  const sheet = await more()
  await sheet.getByRole('button', { name: 'قفل التطبيق' }).click()
  await page.getByTestId('lock-role-grid').waitFor({ state: 'visible', timeout: 15000 })
  await page.waitForTimeout(500)
}
async function saveForm() {
  const save = page.getByRole('button', { name: 'حفظ', exact: true }).last()
  await save.click()
  await page.waitForTimeout(2200)
}

await login('مؤمن', qaEnv('QA_PIN_USER_1'), false)
const dismiss = page.getByRole('button', { name: 'لاحقًا' })
if (await dismiss.isVisible().catch(() => false)) await dismiss.click()
await nav('المستخدمون')
await page.getByRole('heading', { name: 'المستخدمون', exact: true }).waitFor({ timeout: 15000 })
await shot('crud-users-before')

await page.getByRole('button', { name: '+ مستخدم', exact: true }).click()
await page.locator('#user-name').fill(QA_NAME)
await page.locator('#user-role').selectOption('supervisor')
await page.locator('#user-pin').fill(QA_PIN)
await shot('crud-user-create-form')
await saveForm()
await page.getByText('تم حفظ المستخدم', { exact: true }).waitFor({ timeout: 15000 }).catch(() => {})
console.log('created row visible:', await page.getByRole('row').filter({ hasText: QA_NAME }).isVisible().catch(() => false))
await shot('crud-user-created')

const qaRow = page.getByRole('row').filter({ hasText: QA_NAME })
await qaRow.getByRole('button', { name: 'تعديل الصلاحية', exact: true }).click()
await page.locator('#edit-role').selectOption('accountant')
await shot('crud-user-edit-form')
await saveForm()
await page.getByText('تم تعديل المستخدم', { exact: true }).waitFor({ timeout: 15000 }).catch(() => {})
console.log('edited row text:', await qaRow.innerText())
await shot('crud-user-edited')

await logout()
const prompt = await login(QA_NAME, QA_PIN, true)
if (prompt) {
  await page.getByRole('button', { name: 'غيّره دلوقتي', exact: true }).click()
  await page.getByTestId('change-pin-current').waitFor({ timeout: 10000 })
  await page.getByTestId('change-pin-current').fill(QA_PIN)
  await page.getByTestId('change-pin-next').fill(QA_NEW_PIN)
  await page.getByTestId('change-pin-confirm').fill(QA_NEW_PIN)
  await shot('qa-change-pin-form')
  await page.getByRole('button', { name: 'حفظ الـ PIN الجديد', exact: true }).click()
  await page.waitForTimeout(2500)
  console.log('after change url:', page.url())
  console.log('prompt after change:', await page.getByRole('button', { name: 'لاحقًا' }).isVisible().catch(() => false))
  await shot('qa-change-pin-done')
}

await logout()
const promptNewPin = await login(QA_NAME, QA_NEW_PIN, false)
console.log('login with new pin prompt:', promptNewPin)
await shot('qa-login-new-pin')

await logout()
await login('مؤمن', qaEnv('QA_PIN_USER_1'), false)
await nav('المستخدمون')
const rowAgain = page.getByRole('row').filter({ hasText: QA_NAME })
await rowAgain.getByRole('button', { name: 'حذف', exact: true }).click()
await page.getByRole('dialog').getByRole('button', { name: 'حذف', exact: true }).click()
await page.waitForTimeout(2500)
console.log('qa row after delete:', await page.getByRole('row').filter({ hasText: QA_NAME }).isVisible().catch(() => false))
await shot('crud-user-deleted')

fs.writeFileSync(`${OUT}/crud-user.json`, JSON.stringify({ errors: [...new Set(errors)] }, null, 2))
console.log('errors:', JSON.stringify([...new Set(errors)], null, 2))
await browser.close()
