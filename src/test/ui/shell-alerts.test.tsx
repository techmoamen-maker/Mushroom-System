import { beforeEach, describe, expect, it } from 'vitest'
import { Route, Routes, useLocation } from 'react-router-dom'
import { screen, waitFor } from '@testing-library/react'
import { COPY } from '@/src/lib/i18n'
import { Shell } from '@/src/components/Shell'
import { installRuntime, teardownRuntime, type MockServer } from './mock-server'
import { renderWithProviders } from './render'
import { Authenticated, FARM_COLLECTIONS, farmServer } from './farm'

/**
 * PLAN §6.4 tab dot. The dot is the one alert that has to survive a glance from across
 * the grow room, so it is tested as the farmer meets it: the bar itself, with its tab
 * names unchanged for anyone using a screen reader.
 */

function Landed(): React.JSX.Element {
  const location = useLocation()
  return <p>{`landed:${location.pathname}`}</p>
}

function renderShell(server: MockServer, tag: string): void {
  installRuntime(tag, server, FARM_COLLECTIONS)
  renderWithProviders(
    <Authenticated>
      <Routes>
        <Route element={<Shell />}>
          <Route path="/" element={<Landed />} />
          <Route path="/chambers" element={<Landed />} />
        </Route>
      </Routes>
    </Authenticated>,
    '/',
  )
}

beforeEach(() => {
  teardownRuntime()
})

describe('nav dot (§6.4)', () => {
  it('marks the chambers tab while the server reports a deviation', async () => {
    const server = farmServer().onJson('GET', '/api/alerts', {
      data: [
        {
          type: 'env_deviation',
          chamber_id: '12',
          metric: 'co2',
          values: [1400000, 1200000],
          limits: { min: null, max: 1000000 },
        },
      ],
    })

    renderShell(server, 'shell-dot')

    // The exact-name query is the a11y half of the claim: the dot never rewrites the tab.
    // Both surfaces carry it — the phone bar and the desktop sidebar are in the DOM at once.
    const tabs = await screen.findAllByRole('link', { name: COPY.nav.chambers })
    expect(tabs.length).toBeGreaterThan(1)
    await waitFor(() => {
      for (const tab of tabs) {
        expect(tab.querySelector('[data-alert-dot]')).not.toBeNull()
      }
    })
  })

  it('leaves the tab alone when the feed comes back clean', async () => {
    const server = farmServer()
    renderShell(server, 'shell-clean')

    const tabs = await screen.findAllByRole('link', { name: COPY.nav.chambers })
    // Wait for the read to have actually happened, or "no dot" proves nothing.
    await waitFor(() => {
      expect(server.countFor('GET', '/api/alerts')).toBeGreaterThan(0)
    })
    for (const tab of tabs) {
      expect(tab.querySelector('[data-alert-dot]')).toBeNull()
    }
  })
})
