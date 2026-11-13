import { beforeEach, describe, expect, it } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { App } from '@/src/App'
import { COPY } from '@/src/lib/i18n'
import { KPIS, OWNER_USER, loginResponse } from './render'
import { devPinFor } from '../../../api/lib/dev-pins'

const OWNER_PIN = devPinFor('1')
import { installRuntime, jsonResponse, MockServer, teardownRuntime } from './mock-server'

/**
 * F1 replaced the F0 placeholder shell, so these assertions replaced the old
 * `demo-money` smoke test: the app now boots to the lock screen and lands on the
 * live dashboard after a server-verified PIN. Money formatting itself is covered
 * in `src/test/client/offline.test.ts` and `src/test/ui/format.test.ts`.
 */
function seededServer(tag: string): MockServer {
  const server = new MockServer()
  installRuntime(tag, server)
  server
    .onJson('GET', '/api/auth/users', {
      data: [{ id: '1', name: OWNER_USER.name, color: '#1d3f28' }],
      refresh_hint_ms: 300_000,
    })
    .onJson('POST', '/api/auth/login', loginResponse())
    .onJson('GET', '/api/dashboard/kpis', { data: KPIS })
    .on('GET', '/api/sync/greenhouses', () =>
      jsonResponse({ data: [], next_cursor: null, server_time: '2026-10-24T10:00:00.000Z' }),
    )
  return server
}

async function unlock(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(await screen.findByRole('button', { name: OWNER_USER.name }))
  for (const digit of OWNER_PIN) {
    await user.click(screen.getByRole('button', { name: digit }))
  }
  // The fourth digit submits on its own; wait for the lock screen to drop out.
  await waitFor(() => {
    expect(screen.queryByRole('button', { name: COPY.lock.enter })).toBeNull()
  })
}

describe('F1 — shell boot', () => {
  beforeEach(() => {
    teardownRuntime()
  })

  it('renders the RTL document shell and lands on /lock with no token', async () => {
    const server = new MockServer()
    installRuntime('boot', server)
    server.onJson('GET', '/api/auth/users', {
      data: [{ id: '1', name: OWNER_USER.name, color: '#1d3f28' }],
      refresh_hint_ms: 300_000,
    })

    const { container } = render(<App />)

    expect(await screen.findByText(COPY.lock.pickUser)).toBeInTheDocument()
    expect(container.querySelector('[dir="rtl"][lang="ar"]')).not.toBeNull()
    // No chrome on the lock route (PLAN §1.2).
    expect(screen.queryByRole('navigation')).toBeNull()
  })

  it('logs in with a server-verified PIN and shows the dashboard KPIs', async () => {
    const server = seededServer('login')
    const user = userEvent.setup()

    render(<App />)
    await unlock(user)

    expect(await screen.findByText(COPY.dash.revenue)).toBeInTheDocument()
    expect(screen.getByText(COPY.dash.margin)).toBeInTheDocument()
    // The SyncBadge is the one global write-state pill (§3.4).
    expect(screen.getByText(COPY.sync.idle)).toBeInTheDocument()
    await waitFor(() => {
      expect(server.calls.some((call) => call.path === '/api/dashboard/kpis')).toBe(true)
    })
  })

  it('keeps money inside an isolated Latin run', async () => {
    seededServer('bidi')
    const user = userEvent.setup()

    render(<App />)
    await unlock(user)

    const money = await screen.findByText('1,200.00 EGP')
    expect(money.closest('bdi')?.getAttribute('dir')).toBe('ltr')
  })
})
