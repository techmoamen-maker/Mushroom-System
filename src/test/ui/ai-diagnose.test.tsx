import { beforeEach, describe, expect, it } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { COPY } from '@/src/lib/i18n'
import { isoDateToday } from '@/src/lib/format'
import { upsertRecords } from '@/src/lib/data/db'
import { AiDiagnoseScreen } from '@/src/screens/AiDiagnose'
import { RequirePermission } from '@/src/components/primitives/RoleGate'
import { SyncBadge } from '@/src/components/primitives/SyncBadge'
import { ToastHost } from '@/src/components/primitives/Toast'
import { errorResponse, installRuntime, jsonResponse, teardownRuntime, type TestRuntime } from './mock-server'
import { renderWithProviders, LEAD_USER, OWNER_USER, type FixtureUser } from './render'
import { asDocs, cycleRow, FARM_COLLECTIONS, farmServer, greenhouseRow, Authenticated } from './farm'

/**
 * PLAN §4.25/§6.3. The endpoint answers 501, so every claim here is about honesty: the
 * sample stays on the device, the refusal is the server's own sentence, no diagnosis is
 * ever drawn on screen, and the fallback row goes out with the six fields
 * `operationalLogConfig` reads.
 */

const CHAMBER_CHIP = `${greenhouseRow().code} · ${greenhouseRow().name}`

function diagnoseServer(user: FixtureUser = OWNER_USER) {
  const server = farmServer(FARM_COLLECTIONS, user)
  return server
    .on('POST', '/api/ai/diagnose', () =>
      errorResponse('AI_NOT_CONFIGURED', 'خدمة التشخيص مش مفعّلة', 501, { retryable: false }),
    )
    .on('POST', '/api/operational-logs', (call) =>
      jsonResponse({ data: { ...(call.body as Record<string, unknown>), id: '77' } }, 201),
    )
}

function renderAi(user: FixtureUser = OWNER_USER): void {
  renderWithProviders(
    <>
      <Authenticated user={user}>
        <RequirePermission permission="ai.diagnose">
          <AiDiagnoseScreen />
        </RequirePermission>
      </Authenticated>
      <SyncBadge />
      <ToastHost />
    </>,
    '/ai/diagnose',
  )
}

async function seedFarm({ db }: TestRuntime): Promise<void> {
  await upsertRecords(db, 'greenhouses', asDocs(greenhouseRow()))
  await upsertRecords(db, 'cycles', asDocs(cycleRow({ current_phase: 'casing', status: 'active' })))
}

async function pickSample(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  const input = document.getElementById('ai-camera-file')
  if (input === null) {
    throw new Error('no camera input on the diagnose screen')
  }
  await user.upload(input, new File([new Uint8Array([1, 2, 3])], 'sample.jpg', { type: 'image/jpeg' }))
}

async function pickChamber(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(await screen.findByRole('button', { name: CHAMBER_CHIP }))
}

beforeEach(() => {
  teardownRuntime()
})

describe('/ai/diagnose (§4.25)', () => {
  it('gives the capture the keypad touch size, not the 44px default', async () => {
    const server = diagnoseServer()
    await seedFarm(installRuntime('ai-size', server, FARM_COLLECTIONS))
    renderAi()

    const capture = await screen.findByRole('button', { name: COPY.ai.capture })
    expect(capture.className).toContain('size-key')
  })

  it('refuses to send a sample it does not have, and says what is missing', async () => {
    const server = diagnoseServer()
    await seedFarm(installRuntime('ai-nophoto', server, FARM_COLLECTIONS))
    const user = userEvent.setup()
    renderAi()

    await pickChamber(user)
    await user.click(screen.getByRole('button', { name: new RegExp(COPY.ai.send) }))

    expect(await screen.findByText(COPY.ai.noPhoto)).toBeInTheDocument()
    expect(server.countFor('POST', '/api/ai/diagnose')).toBe(0)
  })

  it('keeps the picked photo on the device and out of the outbox', async () => {
    const server = diagnoseServer()
    const harness = installRuntime('ai-photo', server, FARM_COLLECTIONS)
    await seedFarm(harness)
    const user = userEvent.setup()
    renderAi()

    await pickChamber(user)
    await pickSample(user)

    expect(await screen.findByText(COPY.ai.photoSaved)).toBeInTheDocument()
    const media = await harness.db.docs.where('collection').equals('local-media').toArray()
    expect(media).toHaveLength(1)
    expect(media[0]?.data['name']).toBe('sample.jpg')
    expect(await harness.db.outbox.toArray()).toHaveLength(0)
    expect(server.countFor('POST', '/api/ai/diagnose')).toBe(0)
  })

  it('shows the server refusal as the honest card, never a made-up diagnosis', async () => {
    const server = diagnoseServer()
    const harness = installRuntime('ai-501', server, FARM_COLLECTIONS)
    await seedFarm(harness)
    const user = userEvent.setup()
    renderAi()

    await pickChamber(user)
    await pickCycle(user)
    await pickSample(user)
    // Same reason as the offline case below: the file read is async, and clicking send before it lands
    // puts the app on its no-photo branch, so this would assert the refusal card against a screen that
    // never made the request. On an idle machine the read wins the race and the case passes anyway, which
    // is exactly why it used to fail only under load.
    expect(await screen.findByText(COPY.ai.photoSaved)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: new RegExp(COPY.ai.send) }))

    expect(await screen.findByText(COPY.ai.unavailable)).toBeInTheDocument()
    // The sentence appears twice by design — the card, and the toast with its correlation id.
    expect(screen.getAllByText(new RegExp(`^${COPY.ai.unavailable}`))).toHaveLength(2)
    expect(screen.queryByText(COPY.ai.diagnosis)).toBeNull()
    expect(screen.queryByText(COPY.ai.treatment)).toBeNull()

    const sent = server.calls.filter((call) => call.path === '/api/ai/diagnose').at(-1)
    expect(sent?.body).toMatchObject({ chamber_id: '12', cycle_id: '41' })
    expect(JSON.stringify(sent?.body)).not.toContain('data:image')
  })

  it('refuses the diagnosis with the real offline reason and promises no local success', async () => {
    const server = diagnoseServer()
    const harness = installRuntime('ai-offline', server, FARM_COLLECTIONS)
    await seedFarm(harness)
    const user = userEvent.setup()
    renderAi()

    await pickChamber(user)
    await pickSample(user)
    // The file read is async: sending before it lands would test the no-photo path.
    expect(await screen.findByText(COPY.ai.photoSaved)).toBeInTheDocument()
    server.offline = true
    await user.click(screen.getByRole('button', { name: new RegExp(COPY.ai.send) }))

    expect(await screen.findByText(COPY.ai.offline)).toBeInTheDocument()
    expect(screen.queryByText(COPY.ai.diagnosis)).toBeNull()
  })

  it('records the observation with the cycle phase the server already knows', async () => {
    const server = diagnoseServer()
    const harness = installRuntime('ai-log', server, FARM_COLLECTIONS)
    await seedFarm(harness)
    const user = userEvent.setup()
    renderAi()

    await pickChamber(user)
    await pickCycle(user)
    await pickSample(user)
    await user.type(screen.getByLabelText(COPY.opsLog.note), 'بقع بنية')
    await user.click(screen.getByRole('button', { name: COPY.shifts.morning }))
    await user.click(screen.getByRole('button', { name: new RegExp(COPY.ai.logInstead) }))

    await waitFor(() => {
      expect(server.countFor('POST', '/api/operational-logs')).toBe(1)
    })
    const posted = server.calls.find((call) => call.path === '/api/operational-logs')
    expect(posted?.body).toEqual({
      cycle_id: '41',
      chamber_id: '12',
      log_date: isoDateToday(),
      shift: 'morning',
      phase: 'casing',
      tasks: ['inspection'],
      notes: `${COPY.ai.photoPrefix} sample.jpg — بقع بنية`,
    })
    expect(await screen.findByText(COPY.opsLog.saved)).toBeInTheDocument()
  })

  it('names the missing shift instead of queueing a row the server would reject', async () => {
    const server = diagnoseServer()
    const harness = installRuntime('ai-shift', server, FARM_COLLECTIONS)
    await seedFarm(harness)
    const user = userEvent.setup()
    renderAi()

    await pickChamber(user)
    await pickCycle(user)

    const logCard = await cardOf(COPY.opsLog.title)
    await user.click(within(logCard).getByRole('button', { name: new RegExp(COPY.opsLog.save) }))

    expect(await within(logCard).findByText(COPY.opsLog.errShift)).toBeInTheDocument()
    expect(await harness.db.outbox.toArray()).toHaveLength(0)
    expect(server.countFor('POST', '/api/operational-logs')).toBe(0)
  })

  it('holds a row typed with no network in the outbox instead of losing it', async () => {
    const server = diagnoseServer()
    const harness = installRuntime('ai-queue', server, FARM_COLLECTIONS)
    await seedFarm(harness)
    const user = userEvent.setup()
    renderAi()

    await pickChamber(user)
    await pickCycle(user)
    server.offline = true
    await user.click(screen.getByRole('button', { name: COPY.shifts.evening }))
    await user.click(screen.getByRole('button', { name: new RegExp(COPY.opsLog.save) }))

    // The assertions live inside the `waitFor`: a callback that only returns the array never fails, so
    // the wait would resolve on the first poll — which on a starved machine is the empty one.
    const queued = await waitFor(async () => {
      const rows = await harness.db.outbox.toArray()
      expect(rows).toHaveLength(1)
      return rows
    })
    expect(queued[0]?.payload?.['shift']).toBe('evening')
    expect(await screen.findByText(COPY.sync.offline)).toBeInTheDocument()
  })

  it('gives a role without ai.diagnose the shared no-access view (§4.29)', async () => {
    // The lead's own permission list has to come back from `/auth/login` too, or the
    // session the guard reads is the owner's and the test proves nothing.
    const server = diagnoseServer(LEAD_USER)
    await seedFarm(installRuntime('ai-gate', server, FARM_COLLECTIONS))

    renderAi(LEAD_USER)

    expect(await screen.findByText(COPY.states.noAccess)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: COPY.common.backHome })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: COPY.ai.capture })).toBeNull()
  })
})

/** The log card is one `section`; its fields repeat nothing else on the screen. */
async function cardOf(title: string): Promise<HTMLElement> {
  const heading = await screen.findByRole('heading', { level: 2, name: title })
  const card = heading.closest('section')
  if (card === null) {
    throw new Error(`nothing sections the card titled ${title}`)
  }
  return card as HTMLElement
}

async function pickCycle(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(await screen.findByRole('button', { name: 'GH01-B2026-05' }))
}
