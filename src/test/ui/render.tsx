import type { ReactNode } from 'react'
import { configure, render, type RenderResult } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { vi } from 'vitest'
import { SessionProvider } from '@/src/hooks/useSession'

/**
 * Every screen test goes through this module, so it is where the harness config
 * lives. The suite runs the node API project and the jsdom screens on one machine,
 * and a screen that signs in, pulls the cache and then reads is three round trips
 * deep: the default 1 s `findBy` budget was failing at random, which reports a
 * defect that is the runner's, not the app's.
 */
configure({ asyncUtilTimeout: 20_000 })
// The same argument one level up: a query may wait 20 s, so a test that makes several of them cannot
// finish inside Vitest's 5 s whole-test budget on a loaded machine. The budget is wall-clock only —
// no assertion is relaxed by it (TEST-PLAN §9).
vi.setConfig({ testTimeout: 40_000, hookTimeout: 40_000 })

/** Providers a screen needs, minus the router the screen itself installs. */
export function renderWithProviders(ui: ReactNode, route = '/'): RenderResult {
  return render(
    <SessionProvider>
      <MemoryRouter initialEntries={[route]}>{ui}</MemoryRouter>
    </SessionProvider>,
  )
}

export const OWNER_USER = {
  id: '1',
  name: 'المالك',
  role: 'owner',
  permissions: [
    'cycles.read',
    'cycles.create',
    'cycles.update',
    'cycles.phase',
    'cycles.close',
    'cycles.amend_closed',
    'production.read',
    'production.create',
    'expenses.read',
    'expenses.create',
    'expenses.approve',
    'inventory.read',
    'inventory.issue',
    'inventory.receive',
    'inventory.adjust',
    'sales.read',
    'sales.create',
    'sales.return',
    'payments.create',
    'masterdata.read',
    'masterdata.write',
    'audit.read',
    'reports.read',
    'reports.financial',
    'telemetry.read',
    'telemetry.manual',
    'users.manage',
    'alerts.read',
    'ai.diagnose',
  ],
}

export type FixtureUser = typeof OWNER_USER

/**
 * The lead's own permission list, copied from `api/lib/permissions.ts:63-72` rather than
 * imported: the client must not depend on backend modules, but a screen test has to prove
 * it hides a write it was not granted. The lead is the F5 case — it reads expenses and
 * creates them, and the server gives it no `expenses.approve`.
 */
export const LEAD_USER: FixtureUser & { role: 'harvesting_lead' } = {
  id: '5',
  name: 'مسؤول الحصاد',
  role: 'harvesting_lead',
  permissions: [
    'cycles.read',
    'production.read',
    'production.create',
    'inventory.read',
    'telemetry.read',
    'reports.read',
    'masterdata.read',
    'alerts.read',
  ],
}

/** The answer `/auth/login` gives; a role-scoped test passes its own user. */
export function loginResponse(user: FixtureUser = OWNER_USER): unknown {
  return {
    data: {
      token: 'test-token',
      expires_at: '2026-10-24T22:00:00.000Z',
      user,
    },
  }
}

export const KPIS = {
  from: '2026-10-01',
  to: '2026-10-24',
  revenue_piastres: 120000,
  expenses_piastres: 45000,
  margin_piastres: 75000,
  net_weight_g: 31500,
  be_bp: 4200,
  cycles: [{ cycle_id: '4', revenue_piastres: 120000, expenses_piastres: 45000, margin_piastres: 75000 }],
}
