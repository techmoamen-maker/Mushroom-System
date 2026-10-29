import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { COPY } from '@/src/lib/i18n'
import { CYCLE_PHASES, type CyclePhase } from '@/src/lib/data/schema/conventions'
import type { CycleRow } from '@/src/lib/chambers'
import { LOCAL_ID_PREFIX, migratePayload, type CycleSetupErrors, type MigrateDraft } from '@/src/lib/cycleRules'
import { fetchCycle } from '@/src/hooks/api'
import { useApiResource } from '@/src/hooks/useApiResource'
import { useCollection } from '@/src/hooks/useRecords'
import { useSyncSnapshot } from '@/src/hooks/useSyncState'
import { useWrite } from '@/src/hooks/useWrites'
import { Bdi } from '@/src/components/Bdi'
import { Button } from '@/src/components/primitives/Button'
import { DatePicker } from '@/src/components/primitives/DatePicker'
import { EmptyState } from '@/src/components/primitives/EmptyState'
import { ErrorState } from '@/src/components/primitives/ErrorState'
import { NumberField } from '@/src/components/primitives/NumberField'
import { Select, type Option } from '@/src/components/primitives/Select'
import { Card, ScreenTitle, Skeleton } from '@/src/components/primitives/Surface'

/**
 * `/cycles/:id/migrate` — PLAN §4.8: adopt a batch that was already running before
 * the system existed. The write is a `PATCH` on the durable outbox path, so it
 * survives a reload and the optimistic row is the server's own document with the
 * patch applied (FE-3).
 *
 * `PATCH /cycles/:id` needs `If-Match`, and a row this device invented (`local-*`)
 * has no server revision yet — the outbox keeps it under the client id. The screen
 * says so instead of queueing a write that could only fail.
 */
const EMPTY_DRAFT: MigrateDraft = {
  startDate: null,
  phase: null,
  compostKg: '',
  dryKg: '',
  investment: '',
}

const PHASE_OPTIONS: Option[] = CYCLE_PHASES.filter((phase: CyclePhase) => phase !== 'closed').map((phase) => ({
  value: phase,
  label: COPY.phases[phase],
}))

export function CycleMigrateScreen(): React.JSX.Element {
  const params = useParams<{ id: string }>()
  const id = params.id ?? ''
  const navigate = useNavigate()
  const snapshot = useSyncSnapshot()
  const controller = useWrite()

  const cycles = useCollection<CycleRow>('cycles')
  const cached = cycles.rows.find((row) => row.id === id) ?? null
  const isLocal = id.startsWith(LOCAL_ID_PREFIX)
  const remote = useApiResource((api) => fetchCycle(api, id), [id, cycles.loading, cached === null], {
    enabled: !isLocal && !cycles.loading && cached === null,
  })

  const [draft, setDraft] = useState<MigrateDraft>(EMPTY_DRAFT)
  const [errors, setErrors] = useState<CycleSetupErrors>({})

  const cycle = cached ?? remote.data
  if (cycle === null) {
    if (cycles.loading || remote.status === 'loading') {
      return (
        <div className="flex flex-col gap-4">
          <Skeleton className="h-8 w-56" />
          <Skeleton className="h-40 w-full" />
        </div>
      )
    }
    if (remote.status === 'error' || remote.status === 'offline') {
      return <ErrorState error={remote.error} onRetry={remote.reload} />
    }
    return (
      <div className="flex flex-col gap-4">
        <ScreenTitle>{COPY.cycle.migrateTitle}</ScreenTitle>
        <EmptyState title={COPY.cycle.notFound} />
      </div>
    )
  }

  if (isLocal) {
    return (
      <div className="flex flex-col gap-4">
        <ScreenTitle subtitle={cycle.cycle_number}>
          <Bdi>{cycle.batch_id ?? COPY.cycle.batchPending}</Bdi>
        </ScreenTitle>
        <EmptyState title={COPY.cycle.localOnly} />
        <Link to={`/cycles/${encodeURIComponent(id)}`}>
          <Button variant="secondary">{COPY.common.back}</Button>
        </Link>
      </div>
    )
  }

  const submit = async (): Promise<void> => {
    const result = migratePayload(draft)
    if (result.payload === null) {
      setErrors(result.errors)
      return
    }
    setErrors({})
    const queued = await controller.write(
      { collection: 'cycles', op: 'update', docId: cycle.id, payload: result.payload, ifMatch: cycle.rev },
      { success: snapshot.reachable ? COPY.cycle.migrateDone : COPY.states.offlineQueued },
    )
    if (!queued) {
      return
    }
    navigate(`/cycles/${encodeURIComponent(cycle.id)}`)
  }

  return (
    <div className="flex flex-col gap-4">
      <ScreenTitle subtitle={COPY.cycle.migrateTitle}>
        <Bdi>{cycle.batch_id ?? COPY.cycle.batchPending}</Bdi>
      </ScreenTitle>

      {!snapshot.reachable ? (
        <p role="status" className="rounded-[var(--radius-field)] bg-info-soft px-3 py-2 text-sm font-semibold text-info">
          {COPY.states.offlineQueued}
        </p>
      ) : null}

      <Card as="section" className="flex flex-col gap-3">
        <DatePicker
          id="migrate-start"
          label={COPY.cycle.startDate}
          value={draft.startDate ?? cycle.start_date}
          anchorIso={cycle.start_date}
          error={errors.startDate ?? null}
          onValueChange={(iso) => {
            setDraft((current) => ({ ...current, startDate: iso }))
          }}
        />
        <Select
          id="migrate-phase"
          label={COPY.cycle.phase}
          value={draft.phase ?? ''}
          options={PHASE_OPTIONS}
          placeholder={COPY.common.none}
          onChange={(value) => {
            const picked = CYCLE_PHASES.find((phase) => phase === value) ?? null
            setDraft((current) => ({ ...current, phase: picked }))
          }}
        />
        <NumberField
          id="migrate-compost"
          mode="weight"
          label={COPY.cycle.compostWeight}
          unit={COPY.common.kg}
          required
          value={draft.compostKg}
          error={errors.compostKg ?? null}
          onValueChange={(value) => {
            setDraft((current) => ({ ...current, compostKg: value }))
          }}
        />
        <NumberField
          id="migrate-dry"
          mode="weight"
          label={COPY.cycle.dryWeight}
          unit={COPY.common.kg}
          hint={COPY.common.optional}
          value={draft.dryKg}
          error={errors.dryKg ?? null}
          onValueChange={(value) => {
            setDraft((current) => ({ ...current, dryKg: value }))
          }}
        />
        <NumberField
          id="migrate-investment"
          mode="money"
          label={COPY.cycle.investment}
          hint={COPY.common.optional}
          value={draft.investment}
          error={errors.investment ?? null}
          onValueChange={(value) => {
            setDraft((current) => ({ ...current, investment: value }))
          }}
        />
      </Card>

      <div className="flex flex-wrap gap-2">
        <Button variant="primary" block loading={controller.busy} onClick={() => void submit()}>
          {COPY.common.save}
        </Button>
        <Button variant="secondary" onClick={() => navigate(`/cycles/${encodeURIComponent(cycle.id)}`)}>
          {COPY.common.cancel}
        </Button>
      </div>
    </div>
  )
}
