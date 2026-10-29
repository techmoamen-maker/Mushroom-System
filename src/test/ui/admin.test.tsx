import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { Route, Routes } from 'react-router-dom'
import type { ReactElement } from 'react'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { COPY } from '@/src/lib/i18n'
import { upsertRecords, type MushroomDb } from '@/src/lib/data/db'
import { UsersScreen } from '@/src/screens/Users'
import { SettingsScreen } from '@/src/screens/Settings'
import { ToastHost } from '@/src/components/primitives/Toast'
import {
  ADMIN_COLLECTIONS,
  appSettingsDoc,
  approvalLimitsDoc,
  asDocs,
  auditRow,
  Authenticated,
  deviceRow,
  farmServer,
  greenhouseRow,
  requiredLabel,
  settingsBundle,
  userRow,
} from './farm'
import { installRuntime, teardownRuntime, type MockCall, type MockServer } from './mock-server'
import type { Runtime } from '@/src/hooks/runtime'
import { LEAD_USER, OWNER_USER, renderWithProviders, type FixtureUser } from './render'

/**
 * PLAN §4.26–§4.27. The admin screens are the only place in the app that handles a secret, and
 * `users`, `settings` and `devices` are not sync collections — so every test here is one of two
 * claims: the write went out with the fields the server reads and the `rev` it asked for, or the
 * PIN and the device key never stayed anywhere the phone keeps (§INV-8, §FE-3, §FE-4).
 */

beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
})

const NEW_PIN = '4321'
const USERS_PATH = '/api/users'
const SETTINGS_PATH = '/api/settings'
const DEVICES_PATH = '/api/devices'
const AUDIT_PATH = '/api/audit-log'

function renderAt(route: string, ui: ReactElement, user: FixtureUser = OWNER_USER): void {
  renderWithProviders(
    <>
      <Authenticated user={user}>{ui}</Authenticated>
      <ToastHost />
    </>,
    route,
  )
}

function lastCall(server: MockServer, path: string, method: string): MockCall | undefined {
  return server.calls.filter((call) => call.method === method && call.path === path).at(-1)
}

/** Everything the two screens read, with the lists a farm would actually have. */
function adminServer(user: FixtureUser = OWNER_USER): MockServer {
  return farmServer(ADMIN_COLLECTIONS, user)
    .onJson('GET', USERS_PATH, {
      data: [
        userRow(),
        userRow({ id: '5', name: 'مسؤول الحصاد', role: 'harvesting_lead', is_active: false, last_login_at: null, color: '2563EB' }),
      ],
    })
    .onJson('GET', SETTINGS_PATH, { data: settingsBundle() })
    .onJson('GET', DEVICES_PATH, { data: [deviceRow()] })
    .onJson('GET', AUDIT_PATH, { data: [auditRow()], next_cursor: null })
}

function renderUsers(user: FixtureUser = OWNER_USER): void {
  renderAt(
    '/users',
    <Routes>
      <Route path="/users" element={<UsersScreen />} />
    </Routes>,
    user,
  )
}

function renderSettings(user: FixtureUser = OWNER_USER): void {
  renderAt(
    '/settings',
    <Routes>
      <Route path="/settings" element={<SettingsScreen />} />
    </Routes>,
    user,
  )
}

/** The cards arrive with the bundle, so a test that reaches one has to wait for it. */
async function cardOf(title: string): Promise<HTMLElement> {
  const heading = await screen.findByRole('heading', { level: 2, name: title })
  const card = heading.closest('section')
  if (card === null) {
    throw new Error(`nothing sections the card titled ${title}`)
  }
  return card as HTMLElement
}

/** The point of the phase: a PIN must exist only in the request that carried it. */
async function pinFootprint(db: MushroomDb, pin: string): Promise<unknown[]> {
  const cached = await db.docs.toArray()
  const queued = await db.outbox.toArray()
  return [...cached, ...queued].filter((row) => JSON.stringify(row).includes(pin))
}

async function loseConnection(server: MockServer, runtime: Runtime): Promise<void> {
  server.offline = true
  await waitFor(async () => {
    await runtime.refresh()
    expect(runtime.sync.get().reachable).toBe(false)
  })
}

beforeEach(() => {
  teardownRuntime()
})

describe('/users (§4.26)', () => {
  it('paints the list the server sent, marks the signed-in row and keeps the hash out of it', async () => {
    const server = adminServer()
    installRuntime('users-list', server, ADMIN_COLLECTIONS)
    renderUsers()

    const table = await screen.findByRole('table')
    expect(within(table).getByText('المالك')).toBeInTheDocument()
    expect(within(table).getByText(COPY.users.me)).toBeInTheDocument()
    expect(within(table).getByText(COPY.roles.harvesting_lead)).toBeInTheDocument()
    expect(within(table).getByText(COPY.users.inactive)).toBeInTheDocument()
    expect(within(table).queryByText('never-on-the-wire')).toBeNull()

    const leadRow = within(table).getAllByRole('row')[2]
    expect(leadRow).toBeDefined()
    expect(within(leadRow as HTMLElement).getAllByText(COPY.common.notAvailable)).toHaveLength(2)
    expect(server.countFor('GET', '/api/sync/users')).toBe(0)
  })

  it('posts a new user with the five fields and leaves no trace of the PIN on the device', async () => {
    const user = userEvent.setup()
    const server = adminServer().onJson('POST', USERS_PATH, { data: userRow({ id: '6', name: 'عامل الصوبة' }) })
    const { db } = installRuntime('users-create', server, ADMIN_COLLECTIONS)
    renderUsers()
    await screen.findByRole('table')

    await user.click(screen.getByRole('button', { name: COPY.users.add }))
    const form = await cardOf(COPY.users.add)
    await user.type(within(form).getByLabelText(requiredLabel(COPY.users.name)), 'عامل الصوبة')
    await user.selectOptions(within(form).getByLabelText(requiredLabel(COPY.users.role)), 'harvesting_lead')
    await user.type(within(form).getByLabelText(requiredLabel(COPY.users.pin)), NEW_PIN)
    await user.click(within(form).getByRole('button', { name: `${COPY.users.color} 2` }))
    await user.click(within(form).getByRole('button', { name: COPY.common.save }))

    expect(await screen.findByText(COPY.users.saved)).toBeInTheDocument()
    expect(lastCall(server, USERS_PATH, 'POST')?.body).toEqual({
      name: 'عامل الصوبة',
      role: 'harvesting_lead',
      pin: NEW_PIN,
      is_active: true,
      color: '2563EB',
    })
    // The toast is what the server heard; the form closing is what wipes the PIN from the DOM.
    await waitFor(() => expect(document.getElementById('user-pin')).toBeNull())
    expect(await db.outbox.count()).toBe(0)
    expect(await pinFootprint(db, NEW_PIN)).toEqual([])
  })

  it('stops a duplicated name before it reaches the wire', async () => {
    const user = userEvent.setup()
    const server = adminServer()
    const { db } = installRuntime('users-duplicate', server, ADMIN_COLLECTIONS)
    renderUsers()
    await screen.findByRole('table')

    await user.click(screen.getByRole('button', { name: COPY.users.add }))
    const form = await cardOf(COPY.users.add)
    await user.type(within(form).getByLabelText(requiredLabel(COPY.users.name)), 'المالك')
    await user.selectOptions(within(form).getByLabelText(requiredLabel(COPY.users.role)), 'storekeeper')
    await user.type(within(form).getByLabelText(requiredLabel(COPY.users.pin)), NEW_PIN)
    await user.click(within(form).getByRole('button', { name: COPY.common.save }))

    expect(await within(form).findByText(COPY.users.duplicateName)).toBeInTheDocument()
    expect(server.countFor('POST', USERS_PATH)).toBe(0)
    expect(await db.outbox.count()).toBe(0)
  })

  it('refuses a new user with no connection and queues nothing carrying the PIN', async () => {
    const user = userEvent.setup()
    const server = adminServer()
    const { db, runtime } = installRuntime('users-offline', server, ADMIN_COLLECTIONS)
    renderUsers()
    await screen.findByRole('table')

    await user.click(screen.getByRole('button', { name: COPY.users.add }))
    const form = await cardOf(COPY.users.add)
    await user.type(within(form).getByLabelText(requiredLabel(COPY.users.name)), 'عامل الصوبة')
    await user.selectOptions(within(form).getByLabelText(requiredLabel(COPY.users.role)), 'harvesting_lead')
    await user.type(within(form).getByLabelText(requiredLabel(COPY.users.pin)), NEW_PIN)

    await loseConnection(server, runtime)
    await user.click(within(form).getByRole('button', { name: COPY.common.save }))

    // The form notice is on screen from the first render; the second copy is the sticky toast.
    await waitFor(() => expect(screen.getAllByText(COPY.users.createNeedsConnection)).toHaveLength(2))
    expect(server.countFor('POST', USERS_PATH)).toBe(0)
    expect(await db.outbox.count()).toBe(0)
    expect(await pinFootprint(db, NEW_PIN)).toEqual([])
  })

  it('drops the typed PIN the moment the form is closed', async () => {
    const user = userEvent.setup()
    const server = adminServer()
    installRuntime('users-cancel', server, ADMIN_COLLECTIONS)
    renderUsers()
    await screen.findByRole('table')

    await user.click(screen.getByRole('button', { name: COPY.users.add }))
    const form = await cardOf(COPY.users.add)
    await user.type(within(form).getByLabelText(requiredLabel(COPY.users.pin)), NEW_PIN)
    await user.click(within(form).getByRole('button', { name: COPY.common.cancel }))

    expect(document.getElementById('user-pin')).toBeNull()
    expect(server.countFor('POST', USERS_PATH)).toBe(0)
  })

  it('sends only the changed role, with the row rev as If-Match', async () => {
    const user = userEvent.setup()
    const server = adminServer().onJson('PATCH', '/api/users/5', { data: userRow({ id: '5', role: 'storekeeper' }) })
    const { db } = installRuntime('users-edit', server, ADMIN_COLLECTIONS)
    renderUsers()
    const table = await screen.findByRole('table')

    const leadRow = within(table).getAllByRole('row')[2]
    await user.click(within(leadRow as HTMLElement).getByRole('button', { name: COPY.users.edit }))
    const panel = await cardOf(`${COPY.users.edit} — مسؤول الحصاد`)
    await user.selectOptions(within(panel).getByLabelText(COPY.users.role), 'storekeeper')
    await user.click(within(panel).getByRole('button', { name: COPY.common.save }))

    expect(await screen.findByText(COPY.users.updated)).toBeInTheDocument()
    const call = lastCall(server, '/api/users/5', 'PATCH')
    expect(call?.body).toEqual({ role: 'storekeeper' })
    expect(call?.headers['if-match']).toBe('"4"')
    expect(await db.outbox.count()).toBe(0)
  })

  it('keeps the owner out of reach of their own deactivate and delete', async () => {
    const server = adminServer()
    installRuntime('users-self', server, ADMIN_COLLECTIONS)
    renderUsers()
    const table = await screen.findByRole('table')

    const me = within(table).getAllByRole('row')[1]
    expect(me).toBeDefined()
    expect(within(me as HTMLElement).queryByRole('button', { name: COPY.users.deactivate })).toBeNull()
    expect(within(me as HTMLElement).queryByRole('button', { name: COPY.common.delete })).toBeNull()
    const other = within(table).getAllByRole('row')[2]
    expect(within(other as HTMLElement).getByRole('button', { name: COPY.common.delete })).toBeInTheDocument()
  })

  it('asks before it deletes and carries the If-Match the server requires', async () => {
    const user = userEvent.setup()
    const server = adminServer().on('DELETE', '/api/users/5', () => new Response(null, { status: 204 }))
    installRuntime('users-delete', server, ADMIN_COLLECTIONS)
    renderUsers()
    const table = await screen.findByRole('table')

    await user.click(within(within(table).getAllByRole('row')[2] as HTMLElement).getByRole('button', { name: COPY.common.delete }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent(COPY.users.deleteHelp)

    await user.click(within(dialog).getByRole('button', { name: COPY.common.cancel }))
    expect(server.countFor('DELETE', '/api/users/5')).toBe(0)

    await user.click(within(within(table).getAllByRole('row')[2] as HTMLElement).getByRole('button', { name: COPY.common.delete }))
    const confirm = await screen.findByRole('dialog')
    await user.click(within(confirm).getByRole('button', { name: COPY.common.delete }))

    expect(await screen.findByText(COPY.users.deleted)).toBeInTheDocument()
    expect(lastCall(server, '/api/users/5', 'DELETE')?.headers['if-match']).toBe('"4"')
  })

  it('says so out loud when the server refuses a write', async () => {
    const user = userEvent.setup()
    const server = adminServer().on('PATCH', '/api/users/5', () => {
      return new Response(
        JSON.stringify({ error: { code: 'CONFLICT', message: 'نسخة أقدم من السجل', retryable: false, correlation_id: 'corr-uf' } }),
        { status: 409, headers: { 'content-type': 'application/json' } },
      )
    })
    installRuntime('users-conflict', server, ADMIN_COLLECTIONS)
    renderUsers()
    const table = await screen.findByRole('table')

    await user.click(within(within(table).getAllByRole('row')[2] as HTMLElement).getByRole('button', { name: COPY.users.edit }))
    const panel = await cardOf(`${COPY.users.edit} — مسؤول الحصاد`)
    await user.selectOptions(within(panel).getByLabelText(COPY.users.role), 'accountant')
    await user.click(within(panel).getByRole('button', { name: COPY.common.save }))

    // An error toast carries the correlation id in the same paragraph, so the message is a prefix.
    expect(await screen.findByText(/^نسخة أقدم من السجل/)).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: COPY.common.save })).toBeInTheDocument()
  })
})

describe('/settings app and limits (§4.27)', () => {
  it('shows the figures the server fixes and names the ones it does not publish', async () => {
    const server = adminServer()
    installRuntime('settings-read', server, ADMIN_COLLECTIONS)
    renderSettings()

    // The bundle is a direct read, so the first card is the signal that it landed.
    const appCard = await cardOf(COPY.settings.app)
    expect(within(appCard).getByText('EGP')).toBeInTheDocument()
    expect(within(appCard).getByText('Africa/Cairo')).toBeInTheDocument()
    expect(within(appCard).getByText(COPY.settings.serverFixed)).toBeInTheDocument()
    expect(within(appCard).getByText(COPY.settings.notPublished)).toBeInTheDocument()
    expect(screen.getByText('area_days')).toBeInTheDocument()
    expect(await cardOf(COPY.settings.thresholds)).toBeInTheDocument()
    expect(await cardOf(COPY.settings.audit)).toBeInTheDocument()
    expect(server.countFor('GET', '/api/sync/settings')).toBe(0)
  })

  it('patches only what moved, with the document rev as If-Match', async () => {
    const user = userEvent.setup()
    const server = adminServer().onJson('PATCH', '/api/settings/app', { data: appSettingsDoc({ credit_enforcement: false }) })
    installRuntime('settings-app', server, ADMIN_COLLECTIONS)
    renderSettings()

    const appCard = await cardOf(COPY.settings.app)
    expect(within(appCard).getByRole('button', { name: COPY.common.save })).toBeDisabled()

    await user.selectOptions(within(appCard).getByLabelText(COPY.settings.creditEnforcement), 'false')
    await user.click(within(appCard).getByRole('button', { name: COPY.common.save }))

    expect(await screen.findByText(COPY.settings.saved)).toBeInTheDocument()
    const call = lastCall(server, '/api/settings/app', 'PATCH')
    expect(call?.body).toEqual({ credit_enforcement: false })
    expect(call?.headers['if-match']).toBe('"4"')
  })

  it('keeps a typed edit window in Western digits and refuses a blank before the wire', async () => {
    const user = userEvent.setup()
    const server = adminServer()
    installRuntime('settings-edit-window', server, ADMIN_COLLECTIONS)
    renderSettings()

    const appCard = await cardOf(COPY.settings.app)
    const hours = within(appCard).getByLabelText(COPY.settings.editWindow) as HTMLInputElement
    await user.clear(hours)
    await user.type(hours, '٣٠')
    // An Egyptian keyboard types Arabic-Indic digits; the field stores what the server parses (FE-6).
    expect(hours.value).toBe('30')
    expect(within(appCard).getByRole('button', { name: COPY.common.save })).toBeEnabled()

    await user.clear(hours)
    expect(await within(appCard).findByText(COPY.fields.errCount)).toBeInTheDocument()
    expect(within(appCard).getByRole('button', { name: COPY.common.save })).toBeDisabled()
    expect(server.countFor('PATCH', '/api/settings/app')).toBe(0)
  })

  it('sends one typed limit in piastres and nothing else', async () => {
    const user = userEvent.setup()
    const server = adminServer().onJson('PATCH', '/api/settings/approval_limits', {
      data: approvalLimitsDoc({ supervisor: 250_000 }),
    })
    installRuntime('settings-limits', server, ADMIN_COLLECTIONS)
    renderSettings()

    const limitsCard = await cardOf(COPY.settings.approvalLimits)
    const supervisorField = within(limitsCard).getAllByRole('textbox')[1]
    expect(supervisorField).toBeDefined()
    await user.type(supervisorField as HTMLElement, '2500')
    await user.click(within(limitsCard).getByRole('button', { name: COPY.common.save }))

    expect(await screen.findByText(COPY.settings.saved)).toBeInTheDocument()
    const call = lastCall(server, '/api/settings/approval_limits', 'PATCH')
    expect(call?.body).toEqual({ supervisor: 250_000 })
    expect(call?.headers['if-match']).toBe('"2"')
  })

  it('clears both PINs once the server has hashed them', async () => {
    const user = userEvent.setup()
    const server = adminServer().on('POST', '/api/auth/pin', () => new Response(null, { status: 204 }))
    const { db } = installRuntime('settings-pin', server, ADMIN_COLLECTIONS)
    renderSettings()

    const pinCard = await cardOf(COPY.settings.myPin)
    expect(within(pinCard).getByRole('button', { name: COPY.settings.changePin })).toBeInTheDocument()
    await user.type(within(pinCard).getByTestId('pin-current'), '1234')
    await user.type(within(pinCard).getByTestId('pin-next'), NEW_PIN)
    await user.click(within(pinCard).getByRole('button', { name: COPY.settings.changePin }))

    expect(await screen.findByText(COPY.users.pinChanged)).toBeInTheDocument()
    expect(lastCall(server, '/api/auth/pin', 'POST')?.body).toEqual({ current_pin: '1234', new_pin: NEW_PIN })
    await waitFor(() => expect(document.getElementById('pin-current')).toHaveValue(''))
    expect(document.getElementById('pin-next')).toHaveValue('')
    expect(await db.outbox.count()).toBe(0)
    expect(await pinFootprint(db, NEW_PIN)).toEqual([])
  })

  it('refuses to invent a change the endpoint cannot merge', async () => {
    const user = userEvent.setup()
    const server = adminServer()
    installRuntime('settings-readonly', server, ADMIN_COLLECTIONS)
    renderSettings()
    await screen.findByText(COPY.settings.title)

    expect(within(await cardOf(COPY.settings.thresholds)).queryAllByRole('textbox')).toHaveLength(0)
    expect(within(await cardOf(COPY.reports.allocation)).queryAllByRole('textbox')).toHaveLength(0)
    await user.click(within(await cardOf(COPY.settings.approvalLimits)).getByRole('button', { name: COPY.settings.noLimit }))
    expect(server.countFor('PATCH', '/api/settings/thresholds')).toBe(0)
    expect(server.countFor('PATCH', '/api/settings/allocation')).toBe(0)
  })
})

describe('/settings devices and audit (§4.27)', () => {
  it('issues a key, shows it once and never paints the stored hash', async () => {
    const user = userEvent.setup()
    const server = adminServer().onJson('POST', DEVICES_PATH, {
      data: { ...deviceRow(), device_key: 'dk-shown-once' },
    })
    const { db } = installRuntime('devices-create', server, ADMIN_COLLECTIONS)
    await upsertRecords(db, 'greenhouses', asDocs(greenhouseRow()))
    renderSettings()

    const devices = await cardOf(COPY.settings.devices)
    expect(await within(devices).findByText(COPY.settings.keySet)).toBeInTheDocument()
    expect(within(devices).queryByText('[server-only]')).toBeNull()

    await user.click(within(devices).getByRole('button', { name: COPY.settings.newDevice }))
    await user.selectOptions(within(devices).getByLabelText(requiredLabel(COPY.reports.chamberName)), '12')
    await user.type(within(devices).getByLabelText(requiredLabel(COPY.settings.deviceName)), 'حساس التانية')
    await user.click(within(devices).getByRole('button', { name: COPY.common.save }))

    const band = await within(devices).findByText(COPY.settings.keyShownOnce)
    expect(band.parentElement).toHaveTextContent('dk-shown-once')
    expect(lastCall(server, DEVICES_PATH, 'POST')?.body).toEqual({ chamber_id: '12', name: 'حساس التانية', is_active: true })
    expect(await db.outbox.count()).toBe(0)
    expect(await pinFootprint(db, 'dk-shown-once')).toEqual([])
  })

  it('warns before it burns a key and then rotates on the server', async () => {
    const user = userEvent.setup()
    const server = adminServer().onJson('POST', '/api/devices/70/rotate-key', {
      data: { ...deviceRow(), device_key: 'dk-new' },
    })
    installRuntime('devices-rotate', server, ADMIN_COLLECTIONS)
    renderSettings()

    const devices = await cardOf(COPY.settings.devices)
    const row = (await within(devices).findByText('حساس الصوبة الأولى')).closest('tr')
    expect(row).not.toBeNull()
    await user.click(within(row as HTMLElement).getByRole('button', { name: COPY.settings.rotateKey }))

    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent(COPY.settings.keyRotateConfirm)
    await user.click(within(dialog).getByRole('button', { name: COPY.common.confirm }))

    expect(await within(devices).findByText(COPY.settings.keyShownOnce)).toBeInTheDocument()
    expect(server.countFor('POST', '/api/devices/70/rotate-key')).toBe(1)
  })

  it('names an actor from the server list and pages the log with the server cursor', async () => {
    const user = userEvent.setup()
    const server = farmServer(ADMIN_COLLECTIONS, OWNER_USER)
      .onJson('GET', USERS_PATH, { data: [userRow()] })
      .onJson('GET', SETTINGS_PATH, { data: settingsBundle() })
      .onJson('GET', DEVICES_PATH, { data: [deviceRow()] })
      .on('GET', AUDIT_PATH, (call) => {
        const paged = call.search.includes('cursor=c2')
        return jsonResponseFor(paged ? [] : [auditRow()], paged ? null : 'c2')
      })
    installRuntime('audit-page', server, ADMIN_COLLECTIONS)
    renderSettings()

    const auditCard = await cardOf(COPY.settings.audit)
    const table = await within(auditCard).findByRole('table')
    await waitFor(() => expect(within(table).getByText('المالك')).toBeInTheDocument())
    expect(within(table).getByText(COPY.auditActions.update)).toBeInTheDocument()
    expect(within(table).getByText('cycles')).toBeInTheDocument()

    await user.click(within(auditCard).getByRole('button', { name: COPY.fields.loadMore }))
    await waitFor(() => expect(server.calls.filter((call) => call.path === AUDIT_PATH).length).toBeGreaterThan(1))
    expect(
      server.calls.filter((call) => call.path === AUDIT_PATH).at(-1)?.search,
    ).toContain('cursor=c2')
  })

  it('keeps the log, the user list and the device form from a role that was never granted them', async () => {
    const server = farmServer(ADMIN_COLLECTIONS, LEAD_USER)
      .onJson('GET', SETTINGS_PATH, { data: settingsBundle() })
      .onJson('GET', DEVICES_PATH, { data: [deviceRow()] })
    installRuntime('audit-gated', server, ADMIN_COLLECTIONS)
    renderSettings(LEAD_USER)

    // Reaching a bundled card proves the read landed, so the absence below is a real answer.
    const devices = await cardOf(COPY.settings.devices)
    expect(within(devices).queryByRole('button', { name: COPY.settings.newDevice })).toBeNull()
    expect(screen.queryByRole('heading', { level: 2, name: COPY.settings.audit })).toBeNull()
    expect(server.countFor('GET', AUDIT_PATH)).toBe(0)
    expect(server.countFor('GET', USERS_PATH)).toBe(0)
  })
})

/** `GET /audit-log` is a cursor page, so the fixture answers with one. */
function jsonResponseFor(rows: readonly unknown[], nextCursor: string | null): Response {
  return new Response(JSON.stringify({ data: rows, next_cursor: nextCursor }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}
