import { assertNotProduction } from './guard-prod.mjs'
import { chromium } from '@playwright/test'
import crypto from 'node:crypto'
import fs from 'node:fs'

assertNotProduction({ baseUrl: 'https://mushroom-system-app-phi.vercel.app' })

const BASE = 'https://mushroom-system-app-phi.vercel.app'
fs.mkdirSync('qa-screenshots', { recursive: true })

const res = await fetch(`${BASE}/sw.js`, { cache: 'no-store' })
const swText = await res.text()
const swHash = crypto.createHash('sha256').update(swText).digest('hex')
const cacheConst = /const CACHE = '([^']+)'/.exec(swText)?.[1] ?? '(none)'

const context = await chromium.launchPersistentContext('.qa-profile-old-sw', {
  headless: true,
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 1,
  isMobile: true,
  hasTouch: true,
})
const page = context.pages()[0] ?? (await context.newPage())
await page.goto(BASE, { waitUntil: 'networkidle' })
await page.waitForTimeout(2500)
const state = await page.evaluate(async () => {
  await navigator.serviceWorker.ready
  await new Promise((resolve) => setTimeout(resolve, 1000))
  const cacheNames = await caches.keys()
  const registration = await navigator.serviceWorker.getRegistration()
  return {
    controller: navigator.serviceWorker.controller?.scriptURL ?? null,
    active: registration?.active?.scriptURL ?? null,
    activeState: registration?.active?.state ?? null,
    cacheNames,
  }
})
await page.screenshot({ path: 'qa-screenshots/sw-before.png', fullPage: true })
fs.writeFileSync('qa-screenshots/sw-before.json', JSON.stringify({ base: BASE, swHash, cacheConst, ...state }, null, 2))
console.log(JSON.stringify({ base: BASE, swHash, cacheConst, ...state }, null, 2))
await context.close()
