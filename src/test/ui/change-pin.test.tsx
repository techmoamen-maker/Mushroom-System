import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Route, Routes } from 'react-router-dom'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { COPY } from '@/src/lib/i18n'
import { ChangePinScreen } from '@/src/screens/ChangePin'
import { Shell } from '@/src/components/Shell'
import { ToastHost } from '@/src/components/primitives/Toast'
import { Authenticated, farmServer } from './farm'
import { OWNER_USER, renderWithProviders } from './render'
import { installRuntime, teardownRuntime, type MockServer } from './mock-server'
import { devPinFor, mintDevPin } from '../../../api/lib/dev-pins'

const CURRENT_PIN = devPinFor('1')
const NEW_PIN = mintDevPin()
const MISMATCH_PIN = (() => { const p = mintDevPin(); return p === NEW_PIN ? mintDevPin() : p })()

/**
 * First-login rotation: the prompt is a banner, never a gate, and the dedicated
 * `/change-pin` screen rotates the secret through `POST /auth/pin`. The flag is
 * server-derived (`pin_changed`), so the client only mirrors it after a 204.
 */
const LOGIN_WITH_PROMPT = {
  data: {
    token: 'test-token',
    expires_at: '2026-10-24T22:00:00.000Z',
    user: { ...OWNER_USER, pin_changed: false },
  },
}

function appServer(): MockServer {
  return farmServer()
    .onJson('POST', '/api/auth/login', LOGIN_WITH_PROMPT)
    .on('POST', '/api/auth/pin', () => new Response(null, { status: 204 }))
}

function renderApp(): void {
  renderWithProviders(
    <>
      <Authenticated>
        <Routes>
          <Route element={<Shell />}>
            <Route index element={<p>home-marker</p>} />
            <Route path="/change-pin" element={<ChangePinScreen />} />
          </Route>
        </Routes>
      </Authenticated>
      <ToastHost />
    </>,
    '/',
  )
}

beforeEach(() => {
  sessionStorage.clear()
})

afterEach(() => {
  teardownRuntime()
})

describe('first-login PIN rotation', () => {
  it('shows a dismissible prompt and routes to the dedicated screen', async () => {
    installRuntime('pin-prompt', appServer())
    const user = userEvent.setup()
    renderApp()

    expect(await screen.findByText(COPY.pinPrompt.title)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: COPY.pinPrompt.action }))
    expect(await screen.findByRole('heading', { name: COPY.changePinScreen.title })).toBeInTheDocument()
  })

  it('the later button dismisses without blocking the app', async () => {
    installRuntime('pin-later', appServer())
    const user = userEvent.setup()
    renderApp()

    expect(await screen.findByText(COPY.pinPrompt.title)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: COPY.pinPrompt.later }))
    expect(screen.queryByText(COPY.pinPrompt.title)).not.toBeInTheDocument()
    expect(screen.getByText('home-marker')).toBeInTheDocument()
  })

  it('changes the PIN with confirmation, then clears the prompt from the session', async () => {
    const { server } = installRuntime('pin-change', appServer())
    const user = userEvent.setup()
    renderApp()

    await user.click(await screen.findByRole('button', { name: COPY.pinPrompt.action }))
    await screen.findByRole('heading', { name: COPY.changePinScreen.title })

    await user.type(screen.getByTestId('change-pin-current'), CURRENT_PIN)
    await user.type(screen.getByTestId('change-pin-next'), NEW_PIN)
    await user.type(screen.getByTestId('change-pin-confirm'), MISMATCH_PIN)
    await user.click(screen.getByRole('button', { name: COPY.changePinScreen.submit }))
    expect(await screen.findByText(COPY.changePinScreen.mismatch)).toBeInTheDocument()
    expect(server.countFor('POST', '/api/auth/pin')).toBe(0)

    await user.clear(screen.getByTestId('change-pin-confirm'))
    await user.type(screen.getByTestId('change-pin-confirm'), NEW_PIN)
    await user.click(screen.getByRole('button', { name: COPY.changePinScreen.submit }))

    expect(await screen.findByText('home-marker')).toBeInTheDocument()
    const call = server.calls.find((item) => item.method === 'POST' && item.path === '/api/auth/pin')
    expect(call?.body).toEqual({ current_pin: CURRENT_PIN, new_pin: NEW_PIN })
    await waitFor(() => expect(screen.queryByText(COPY.pinPrompt.title)).not.toBeInTheDocument())
  })
})
