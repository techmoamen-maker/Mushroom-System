import { useState } from 'react'
import type { ReactNode } from 'react'
import { Link, useParams } from 'react-router-dom'
import { COPY } from '@/src/lib/i18n'
import { formatDate, kgFromGrams, moneyEgp, daysLabel } from '@/src/lib/format'
import type { ChamberRow, CycleRow } from '@/src/lib/chambers'
import type { VarietyDoc } from '@/src/lib/data/schema/group-farm'
import { CYCLE_PHASES, type CyclePhase } from '@/src/lib/data/schema/conventions'
import {
  LOCAL_ID_PREFIX,
  buildAmendChanges,
  phaseTimeline,
  type CycleAmendDraft,
  type CycleAmendErrors,
  type PhaseHistoryRow,
} from '@/src/lib/cycleRules'
import { fetchCycle, fetchSchedule, postAmendCycle, postCloseCycle, postPhase } from '@/src/hooks/api'
import { useApiResource } from '@/src/hooks/useApiResource'
import { useAction } from '@/src/hooks/useWrites'
import { useSession } from '@/src/hooks/useSession'
import { useCollection } from '@/src/hooks/useRecords'
import { useSyncSnapshot } from '@/src/hooks/useSyncState'
import { getRuntime } from '@/src/hooks/runtime'
import { Bdi } from '@/src/components/Bdi'
import { PhaseControl } from '@/src/components/PhaseControl'
import { Button } from '@/src/components/primitives/Button'
import { ConfirmDialog } from '@/src/components/primitives/ConfirmDialog'
import { DatePicker } from '@/src/components/primitives/DatePicker'
import { EmptyState } from '@/src/components/primitives/EmptyState'
import { ErrorState } from '@/src/components/primitives/ErrorState'
import { NumberField } from '@/src/components/primitives/NumberField'
import { TextArea } from '@/src/components/primitives/TextField'
import { Card, Chip, ScreenTitle, SectionTitle, Skeleton } from '@/src/components/primitives/Surface'

/**
 * `/cycles/:id` — PLAN §4.7. The cycle doc is a synced collection, so the cached
 * row is the first read and `GET /cycles/:id` is the fallback for a row this device
 * has never seen (a `local-*` id is skipped: the server would answer 404 for it).
 *
 * The timeline pairs the server's planned windows with the cached
 * `chamber_phase_history` dates. Nothing here is dated from the device clock, and
 * an unfinished phase keeps a null actual length instead of an invented one.
 */

type VarietyRow = VarietyDoc & { id: string }

const STATUS_TONE: Record<CycleRow['status'], 'success' | 'neutral' | 'warning' | 'danger'> = {
  active: 'success',
  closed: 'neutral',
  draft: 'warning',
  abandoned: 'danger',
}

const STATUS_LABEL: Record<CycleRow['status'], string> = {
  active: COPY.cycle.active,
  closed: COPY.cycle.closed,
  draft: COPY.cycle.draft,
  abandoned: COPY.cycle.abandoned,
}

/** The server's schedule can name a phase the template invented; fall back to the raw token. */
const PHASE_LABELS = new Map<string, string>(CYCLE_PHASES.map((phase) => [phase, COPY.phases[phase]]))

function phaseLabel(phase: string): string {
  return PHASE_LABELS.get(phase) ?? phase
}

const EMPTY_AMEND: CycleAmendDraft = {
  reason: '',
  startDate: null,
  compostKg: '',
  dryKg: '',
  investment: '',
}

function Line({ label, children }: { label: string; children: ReactNode }): React.JSX.Element {
  return (
    <p className="flex flex-wrap items-center gap-1 text-sm text-ink-2">
      <span>{`${label}: `}</span>
      <span className="font-semibold text-ink">{children}</span>
    </p>
  )
}

export function CycleProfileScreen(): React.JSX.Element {
  const params = useParams<{ id: string }>()
  const id = params.id ?? ''
  const runtime = getRuntime()
  const session = useSession()
  const snapshot = useSyncSnapshot()
  const action = useAction()

  const cycles = useCollection<CycleRow>('cycles')
  const history = useCollection<PhaseHistoryRow>('chamber_phase_history')
  const chambers = useCollection<ChamberRow>('greenhouses')
  const varieties = useCollection<VarietyRow>('varieties')

  const isLocal = id.startsWith(LOCAL_ID_PREFIX)
  const cached = cycles.rows.find((row) => row.id === id) ?? null
  const remote = useApiResource((api) => fetchCycle(api, id), [id, cycles.loading, cached === null], {
    enabled: !isLocal && !cycles.loading && cached === null,
  })
  const schedule = useApiResource((api) => fetchSchedule(api, id), [id], {
    enabled: !isLocal && session.canAny(['cycles.read']),
  })

  const [closeNote, setCloseNote] = useState('')
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [amendOpen, setAmendOpen] = useState(false)
  const [amendDraft, setAmendDraft] = useState<CycleAmendDraft>(EMPTY_AMEND)
  const [amendErrors, setAmendErrors] = useState<CycleAmendErrors>({})

  const doc = cached ?? remote.data
  if (doc === null) {
    if (cycles.loading || (remote.status === 'loading' && !isLocal)) {
      return (
        <div className="flex flex-col gap-4">
          <Skeleton className="h-8 w-56" />
          <Skeleton className="min-h-[var(--size-chamber-card)] w-full" />
          <Skeleton className="h-40 w-full" />
        </div>
      )
    }
    if (remote.status === 'error' || remote.status === 'offline') {
      return <ErrorState error={remote.error} onRetry={remote.reload} />
    }
    return (
      <div className="flex flex-col gap-4">
        <ScreenTitle>{COPY.cycle.title}</ScreenTitle>
        <EmptyState title={isLocal ? COPY.cycle.localOnly : COPY.cycle.notFound} />
      </div>
    )
  }

  const chamber = chambers.rows.find((row) => row.id === doc.greenhouse_id) ?? null
  const variety = varieties.rows.find((row) => row.id === doc.variety_id) ?? null
  const cycleHistory = history.rows.filter((row) => row.cycle_id === doc.id)
  const rows = phaseTimeline(schedule.data?.phases ?? [], cycleHistory)
  // A `local-*` id is this device's own: the server has never seen it, so every
  // action endpoint would answer 404. Re-keying the cache row is a Backend ask.
  const canPhase = !isLocal && session.canAny(['cycles.phase']) && doc.status === 'active'
  const canClose = !isLocal && session.canAny(['cycles.close']) && doc.status === 'active'
  const canAmend = !isLocal && session.canAny(['cycles.amend_closed']) && doc.status === 'closed'
  const canMigrate = !isLocal && session.canAny(['cycles.update']) && doc.status === 'active'

  const movePhase = (to: CyclePhase): void => {
    void action.run((api) => postPhase(api, doc.id, { to_phase: to, is_manual_override: false }), {
      success: `${COPY.cycle.phaseMoved} ${COPY.phases[to]}`,
      collection: 'cycles',
    })
  }

  const closeCycle = (): void => {
    void action
      .run((api) => postCloseCycle(api, doc.id, closeNote.trim() === '' ? {} : { close_note: closeNote.trim() }), {
        success: COPY.cycle.closedDone,
        collection: 'cycles',
      })
      .then((result) => {
        if (result !== null) {
          setConfirmOpen(false)
        }
      })
  }

  const submitAmend = (): void => {
    const result = buildAmendChanges(amendDraft)
    if (result.changes === null) {
      setAmendErrors(result.errors)
      return
    }
    setAmendErrors({})
    const changes = result.changes
    void action
      .run((api) => postAmendCycle(api, doc.id, { reason: amendDraft.reason.trim(), changes }), {
        success: COPY.cycle.migrateDone,
        collection: 'cycles',
      })
      .then((closed) => {
        if (closed !== null) {
          setAmendOpen(false)
          setAmendDraft(EMPTY_AMEND)
        }
      })
  }

  return (
    <div className="flex flex-col gap-4">
      <ScreenTitle subtitle={doc.cycle_number}>
        <Bdi>{doc.batch_id ?? COPY.cycle.batchPending}</Bdi>
      </ScreenTitle>

      <div className="flex flex-wrap items-center gap-2">
        <Chip tone={STATUS_TONE[doc.status]}>{STATUS_LABEL[doc.status]}</Chip>
        <Chip tone="info">{COPY.phases[doc.current_phase]}</Chip>
        {doc.setup_mode === 'migrated' ? <Chip tone="neutral">{COPY.cycle.modeMigrated}</Chip> : null}
        {doc.amended_after_close ? <Chip tone="warning">{COPY.cycle.amend}</Chip> : null}
      </div>

      {isLocal && doc.batch_id === null ? (
        <p role="status" className="rounded-[var(--radius-field)] bg-warning-soft px-3 py-2 text-sm font-semibold text-warning">
          {COPY.cycle.localOnly}
        </p>
      ) : null}

      <Card as="section" className="flex flex-col gap-2">
        <SectionTitle>{COPY.cycle.title}</SectionTitle>
        {chamber === null ? (
          <Line label={COPY.cycle.chamber}>{COPY.common.notAvailable}</Line>
        ) : (
          <Line label={COPY.cycle.chamber}>
            <Link
              to={`/chambers/${encodeURIComponent(chamber.code)}`}
              className="inline-flex min-h-[var(--size-touch)] items-center gap-1 text-brand-700 hover:underline"
              aria-label={COPY.dash.openChamber}
            >
              <Bdi>{chamber.code}</Bdi>
              <span className="text-ink-2">{chamber.name}</span>
            </Link>
          </Line>
        )}
        <Line label={COPY.cycle.variety}>{variety?.name ?? COPY.common.notAvailable}</Line>
        <Line label={COPY.cycle.startDate}>
          <Bdi>{formatDate(doc.start_date)}</Bdi>
        </Line>
        <Line label={COPY.cycle.phaseCurrent}>
          <Bdi>{doc.phase_start_date === null ? COPY.common.notAvailable : formatDate(doc.phase_start_date)}</Bdi>
        </Line>
        <Line label={COPY.cycle.flush}>
          <Bdi>{doc.active_flush === null ? COPY.common.notAvailable : String(doc.active_flush)}</Bdi>
        </Line>
        <Line label={COPY.cycle.compostWeight}>
          <Bdi>{doc.compost_qty_g === null ? COPY.common.notAvailable : kgFromGrams(doc.compost_qty_g)}</Bdi>
        </Line>
        <Line label={COPY.cycle.dryWeight}>
          <Bdi>{doc.compost_dry_weight_g === null ? COPY.common.notAvailable : kgFromGrams(doc.compost_dry_weight_g)}</Bdi>
        </Line>
        <Line label={COPY.cycle.investment}>
          <Bdi>{doc.initial_investment_piastres === null ? COPY.common.notAvailable : moneyEgp(doc.initial_investment_piastres)}</Bdi>
        </Line>
        {doc.closed_at === null ? null : (
          <Line label={COPY.cycle.closedAt}>
            <Bdi>{formatDate(doc.closed_at)}</Bdi>
          </Line>
        )}
        {doc.close_note === null || doc.close_note === '' ? null : (
          <Line label={COPY.cycle.closeNote}>{doc.close_note}</Line>
        )}
      </Card>

      {canPhase ? (
        <Card as="section">
          <PhaseControl phase={doc.current_phase} busy={action.busy} onMove={movePhase} />
        </Card>
      ) : null}

      <Card as="section" className="flex flex-col gap-2">
        <SectionTitle>{COPY.cycle.schedule}</SectionTitle>
        {/* §6.4: the server names the next operational moment; this only says when. */}
        {schedule.data === null || schedule.data.next_alert_at === null ? null : (
          <p className="text-sm font-semibold text-warning">
            {`${COPY.cycle.nextAlert} `}
            <Bdi className="tabular-nums">{formatDate(schedule.data.next_alert_at)}</Bdi>
          </p>
        )}
        {isLocal ? (
          <p className="text-sm text-ink-2">{COPY.cycle.localOnly}</p>
        ) : schedule.status === 'loading' ? (
          <div className="flex flex-col gap-2">
            {Array.from({ length: 4 }, (_, index) => (
              <Skeleton key={index} className="h-12 w-full" />
            ))}
          </div>
        ) : schedule.status === 'error' ? (
          <ErrorState error={schedule.error} onRetry={schedule.reload} title={COPY.states.errorGeneric} />
        ) : schedule.status === 'offline' && schedule.data === null ? (
          <p className="text-sm font-semibold text-ink-2">{COPY.states.offlineBanner}</p>
        ) : rows.length === 0 ? (
          <EmptyState title={COPY.cycle.scheduleEmpty} />
        ) : (
          <>
            {snapshot.reachable ? null : <p className="text-xs text-ink-3">{COPY.chamber.offline}</p>}
            <ol className="flex flex-col gap-2">
              {rows.map((row) => (
                <li
                  key={row.phase}
                  aria-current={row.phase === doc.current_phase ? 'step' : undefined}
                  className="flex flex-wrap items-center gap-2 border-s-2 border-line ps-3 text-sm"
                >
                  <span className={row.phase === doc.current_phase ? 'font-semibold text-brand-700' : 'font-semibold text-ink'}>
                    {phaseLabel(row.phase)}
                  </span>
                  <span className="text-ink-2">
                    {`${COPY.cycle.planned} `}
                    <Bdi className="tabular-nums">{`${row.plannedFrom} → ${row.plannedTo}`}</Bdi>
                    {` — ${daysLabel(row.plannedDays)}`}
                  </span>
                  {row.actualFrom === null ? null : (
                    <span className="text-ink-2">
                      {`${COPY.cycle.actual} `}
                      <Bdi className="tabular-nums">{formatDate(row.actualFrom)}</Bdi>
                      {row.actualDays === null ? null : ` — ${daysLabel(row.actualDays)}`}
                    </span>
                  )}
                </li>
              ))}
            </ol>
            {cycleHistory.length === 0 ? <p className="text-xs text-ink-3">{COPY.cycle.historyEmpty}</p> : null}
          </>
        )}
      </Card>

      {canClose ? (
        <Card as="section" className="flex flex-col gap-3">
          <TextArea
            id="cycle-close-note"
            label={COPY.cycle.closeReason}
            hint={COPY.common.optional}
            value={closeNote}
            maxLength={2000}
            onValueChange={setCloseNote}
          />
          <Button variant="danger" onClick={() => setConfirmOpen(true)}>
            {COPY.cycle.closeCycle}
          </Button>
          <ConfirmDialog
            open={confirmOpen}
            title={COPY.cycle.closeConfirm}
            body={closeNote.trim() === '' ? null : <Line label={COPY.cycle.closeNote}>{closeNote.trim()}</Line>}
            confirmLabel={COPY.cycle.closeCycle}
            cancelLabel={COPY.common.cancel}
            destructive
            busy={action.busy}
            onConfirm={closeCycle}
            onCancel={() => {
              setConfirmOpen(false)
            }}
          />
        </Card>
      ) : null}

      {canAmend ? (
        <Card as="section" className="flex flex-col gap-3">
          {amendOpen ? (
            <>
              <TextArea
                id="cycle-amend-reason"
                label={COPY.cycle.amendReason}
                required
                value={amendDraft.reason}
                error={amendErrors.reason ?? null}
                onValueChange={(value) => {
                  setAmendDraft((current) => ({ ...current, reason: value }))
                }}
              />
              <DatePicker
                id="cycle-amend-start"
                label={COPY.cycle.startDate}
                value={amendDraft.startDate ?? doc.start_date}
                anchorIso={doc.start_date}
                onValueChange={(iso) => {
                  setAmendDraft((current) => ({ ...current, startDate: iso }))
                }}
              />
              <NumberField
                id="cycle-amend-compost"
                mode="weight"
                label={COPY.cycle.compostWeight}
                unit={COPY.common.kg}
                hint={COPY.common.optional}
                value={amendDraft.compostKg}
                error={amendErrors.compostKg ?? null}
                onValueChange={(value) => {
                  setAmendDraft((current) => ({ ...current, compostKg: value }))
                }}
              />
              <NumberField
                id="cycle-amend-dry"
                mode="weight"
                label={COPY.cycle.dryWeight}
                unit={COPY.common.kg}
                hint={COPY.common.optional}
                value={amendDraft.dryKg}
                error={amendErrors.dryKg ?? null}
                onValueChange={(value) => {
                  setAmendDraft((current) => ({ ...current, dryKg: value }))
                }}
              />
              <NumberField
                id="cycle-amend-investment"
                mode="money"
                label={COPY.cycle.investment}
                hint={COPY.common.optional}
                value={amendDraft.investment}
                error={amendErrors.investment ?? null}
                onValueChange={(value) => {
                  setAmendDraft((current) => ({ ...current, investment: value }))
                }}
              />
              <div className="flex flex-wrap gap-2">
                <Button variant="primary" loading={action.busy} onClick={submitAmend}>
                  {COPY.common.save}
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => {
                    setAmendOpen(false)
                    setAmendErrors({})
                  }}
                >
                  {COPY.common.cancel}
                </Button>
              </div>
            </>
          ) : (
            <Button variant="secondary" onClick={() => setAmendOpen(true)}>
              {COPY.cycle.amend}
            </Button>
          )}
        </Card>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {canMigrate ? (
          <Link to={`/cycles/${encodeURIComponent(doc.id)}/migrate`}>
            <Button variant="secondary">{COPY.cycle.migrate}</Button>
          </Link>
        ) : null}
        {session.canAny(['cycles.update']) && !canMigrate && doc.status === 'active' ? (
          <Button
            variant="ghost"
            onClick={() => {
              void runtime.refresh({ collection: 'cycles' })
            }}
          >
            {COPY.common.refresh}
          </Button>
        ) : null}
        <Link to="/cycles">
          <Button variant="ghost">{COPY.cycle.list}</Button>
        </Link>
      </div>
    </div>
  )
}
