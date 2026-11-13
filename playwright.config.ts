import { defineConfig, devices } from '@playwright/test'
import { mintDevPin } from './api/lib/dev-pins'

/**
 * The real-browser suite. It runs against the production build served by `scripts/e2e-server.ts` — the same
 * origin for `dist/` and `/api` that `apiBaseUrl()` produces when `VITE_CONVEX_SITE_URL` is unset — because
 * a service worker only exists in a production build (`src/main.tsx` registers it under `import.meta.env.PROD`).
 *
 * `VITE_CONVEX_SITE_URL` is forced empty here as well: nothing in this suite may talk to a deployed
 * Convex deployment.
 */
const BASE_URL = 'http://127.0.0.1:4173'

/**
 * The PIN the seeded owner gets for this run. It is minted here — not committed — and handed to both sides
 * that need it: the e2e server seeds it, the spec logs in with it. Playwright workers are forked from this
 * process, so the workers inherit it through `process.env`.
 */
const E2E_PIN = process.env['PIN_USER_1'] ?? mintDevPin()
process.env['PIN_USER_1'] = E2E_PIN

export default defineConfig({
  testDir: './src/test/e2e',
  timeout: 180_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: BASE_URL,
    trace: 'retain-on-failure',
    video: 'off',
  },
  webServer: {
    command: 'npx tsx scripts/e2e-server.ts',
    url: `${BASE_URL}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: 'pipe',
    stderr: 'pipe',
    env: { VITE_CONVEX_SITE_URL: '', E2E_PORT: '4173', LOG_LEVEL: 'warn', PIN_USER_1: E2E_PIN },
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
})
