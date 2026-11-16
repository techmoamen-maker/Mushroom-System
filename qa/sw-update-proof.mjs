import { assertNotProduction } from './guard-prod.mjs'
import { chromium } from '@playwright/test'
import crypto from 'node:crypto'
import fs from 'node:fs'

assertNotProduction({ baseUrl: 'https://mushroom-system-app-phi.vercel.app' })

const BASE = 'https://mushroom-system-app-phi.vercel.app'
fs.mkdirSync('qa-screenshots', { recursive: true })

const res = await fetch(`${BASE}/sw.js`, { cache: 'no-store' })
const newSwText = await res.text()
const newSwHash = crypto.createHash('sha256').update(newSwText).digest('hex')
const newCacheConst = /const CACHE = '([^']+)'/.exec(newSwText)?.[1] ?? '(none)'

const context = await chromium.launchPersistentContext('.qa-profile-old-sw', {
  headless: true,
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 1,
  isMobile: true,
  hasTouch: true,
})
const page = context.pages()[0] ?? (await context.newPage())
await page.goto(BASE, { waitUntil: 'networkidle' })

const before = await page.evaluate(async () => {
  const registration = await navigator.serviceWorker.getRegistration()
  return {
    controller: navigator.serviceWorker.controller?.scriptURL ?? null,
    activeState: registration?.active?.state ?? null,
    cacheNames: await caches.keys(),
    asset: [...document.scripts].map((s) => s.src).filter(Boolean),
  }
})

const banner = page.getByRole('status').filter({ hasText: 'توجد نسخة جديدة من التطبيق' })
let bannerAppeared = false
try {
  await banner.waitFor({ state: 'visible', timeout: 30000 })
  bannerAppeared = true
} catch {
  bannerAppeared = false
}
await page.screenshot({ path: 'qa-screenshots/sw-update-prompt.png', fullPage: true })

if (bannerAppeared) {
  await banner.getByRole('button', { name: 'تحديث' }).click()
  await page.waitForLoadState('networkidle')
  await page.waitForTimeout(2500)
}

const after = await page.evaluate(async () => {
  await navigator.serviceWorker.ready
  const registration = await navigator.serviceWorker.getRegistration()
  return {
    controller: navigator.serviceWorker.controller?.scriptURL ?? null,
    activeState: registration?.active?.state ?? null,
    cacheNames: await caches.keys(),
    asset: [...document.scripts].map((s) => s.src).filter(Boolean),
  }
})
await page.screenshot({ path: 'qa-screenshots/sw-after-reload.png', fullPage: true })

const report = {
  base: BASE,
  newSwHash,
  newCacheConst,
  bannerAppeared,
  before,
  after,
  oldCacheGone: before.cacheNames.some((name) => !after.cacheNames.includes(name)),
  newCachePresent: after.cacheNames.includes(newCacheConst),
}
fs.writeFileSync('qa-screenshots/sw-update-proof.json', JSON.stringify(report, null, 2))
console.log(JSON.stringify(report, null, 2))
await context.close()
