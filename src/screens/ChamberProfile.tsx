import { useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { COPY } from '@/src/lib/i18n'
import { formatDate, isoDateToday } from '@/src/lib/format'
import { chamberStateOf } from '@/src/lib/chambers'
import { dayCountInclusive } from '@/src/lib/cycleRules'
import type { CyclePhase } from '@/src/lib/data/schema/conventions'
import { fetchAlerts, fetchChamberByCode, fetchSchedule, postPhase, type EnvDeviation } from '@/src/hooks/api'
import { useApiResource } from '@/src/hooks/useApiResource'
import { useAction } from '@/src/hooks/useWrites'
import { useSession } from '@/src/hooks/useSession'
import { Bdi } from '@/src/components/Bdi'
import { AlertBanner } from '@/src/components/AlertsCard'
import { EnvironmentPanel } from '@/src/components/EnvironmentPanel'
import { ManualReadingForm } from '@/src/components/ManualReadingForm'
import { PhaseControl } from '@/src/components/PhaseControl'
import { Button } from '@/src/components/primitives/Button'
import { Card, ChamberChip, ScreenTitle, Skeleton } from '@/src/components/primitives/Surface'
import { ErrorState } from '@/src/components/primitives/ErrorState'
import { EmptyState } from '@/src/components/primitives/EmptyState'

/**
 * `/chambers/:code` — PLAN §4.4 + §5. One screen, three tabs: the environment chart,
 * the cycle in it, and the farmer's manual reading. The panels mount one at a time,
 * so a farmer who never opens the chart never pays for recharts and a farmer who
 * never opens الدورة never fires the schedule request (FE-10).
 *
 * `GET /chambers/by-code` is gated by `cycles.read` (there is no `chambers.read` in
 * `api/lib/permissions.ts`), and the tabs a role cannot use are absent rather than
 * disabled — the same rule the nav follows.
 */

type TabKey = 'chart' | 'cycle' | 'manual'

interface Tab {
  key: TabKey
  label: string
}

function tabsOf(canChart: boolean, canManual: boolean): Tab[] {
  const tabs: Tab[] = []
  if (canChart) {
    tabs.push({ key: 'chart', label: COPY.chamber.chartTab })
  }
  tabs.push({ key: 'cycle', label: COPY.chamber.cycleTab })
  if (canManual) {
    tabs.push({ key: 'manual', label: COPY.chamber.manualTab })
  }
  return tabs
}

export function ChamberProfileScreen(): React.JSX.Element {
  const params = useParams<{ code: string }>()
  const code = params.code ?? ''
  const session = useSession()
  const action = useAction()
  const profile = useApiResource((api) => fetchChamberByCode(api, code), [code], { enabled: code !== '' })
  const alerts = useApiResource(
    (api) => fetchAlerts(api),
    [code, profile.status],
    { isEmpty: (rows) => rows.length === 0, enabled: profile.status === 'success' },
  )

  const tabs = tabsOf(session.canAny(['telemetry.read']), session.canAny(['telemetry.manual']))
  const [tab, setTab] = useState<TabKey>('chart')
  const tabRefs = useRef(new Map<TabKey, HTMLButtonElement | null>())
  // A farmer whose role cannot chart has no chart tab to be selected: the first tab
  // that exists takes over, without a state-syncing effect.
  const active = tabs.some((item) => item.key === tab) ? tab : (tabs[0]?.key ?? 'cycle')
  const selected = Math.max(
    0,
    tabs.findIndex((item) => item.key === active),
  )

  const focusTab = (index: number): void => {
    const item = tabs[(index + tabs.length) % tabs.length]
    if (item === undefined) {
      return
    }
    setTab(item.key)
    tabRefs.current.get(item.key)?.focus()
  }

  if (profile.status === 'loading') {
    return (
      <div className="flex flex-col gap-4">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="min-h-[var(--size-chamber-card)] w-full" />
      </div>
    )
  }
  if (profile.status === 'error' || profile.data === null) {
    return <ErrorState error={profile.error} onRetry={profile.reload} title={COPY.states.errorGeneric} />
  }

  const chamber = profile.data.chamber
  const activeCycle = profile.data.active_cycle
  const state = chamberStateOf(chamber, activeCycle)
  const canPhase = session.canAny(['cycles.phase']) && activeCycle !== null
  const chamberAlerts = (alerts.data ?? []).filter(
    (alert): alert is EnvDeviation => alert.type === 'env_deviation' && alert.chamber_id === chamber.id,
  )

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ScreenTitle subtitle={chamber.name}>
          <Bdi>{chamber.code}</Bdi>
        </ScreenTitle>
        <ChamberChip state={state} label={COPY.chamberStates[state]} />
      </div>

      <AlertBanner alerts={chamberAlerts} />

      <div
        role="tablist"
        aria-label={COPY.chamber.title}
        className="flex flex-wrap gap-1 border-b border-line"
        onKeyDown={(event) => {
          // RTL tablist: the next tab sits to the left, so the arrows read reversed.
          if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
            event.preventDefault()
            focusTab(selected + 1)
          } else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
            event.preventDefault()
            focusTab(selected - 1)
          } else if (event.key === 'Home') {
            event.preventDefault()
            focusTab(0)
          } else if (event.key === 'End') {
            event.preventDefault()
            focusTab(tabs.length - 1)
          }
        }}
      >
        {tabs.map((item) => (
          <button
            key={item.key}
            ref={(node) => {
              tabRefs.current.set(item.key, node)
            }}
            type="button"
            role="tab"
            id={`tab-${item.key}`}
            aria-controls={`panel-${item.key}`}
            aria-selected={item.key === active}
            tabIndex={item.key === active ? 0 : -1}
            onClick={() => setTab(item.key)}
            className={`min-h-[var(--size-touch)] border-b-2 px-4 text-sm font-semibold ${
              item.key === active ? 'border-brand-600 text-brand-700' : 'border-transparent text-ink-2'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div role="tabpanel" id={`panel-${active}`} aria-labelledby={`tab-${active}`} className="flex flex-col gap-4">
        {active === 'chart' ? <EnvironmentPanel chamberId={chamber.id} /> : null}
        {active === 'cycle' ? (
          <CyclePanel
            cycleId={activeCycle?.id ?? ''}
            batchId={activeCycle?.batch_id ?? null}
            startDate={activeCycle?.start_date ?? ''}
            phase={activeCycle?.current_phase ?? null}
          />
        ) : null}
        {active === 'manual' ? (
          <ManualReadingForm
            chamberId={chamber.id}
            onRecorded={() => {
              void profile.reload()
            }}
          />
        ) : null}
      </div>

      {canPhase && activeCycle !== null ? (
        <Card as="section">
          <PhaseControl
            phase={activeCycle.current_phase}
            busy={action.busy}
            onMove={(to: CyclePhase) => {
              void action.run((api) => postPhase(api, activeCycle.id, { to_phase: to, is_manual_override: false }), {
                success: COPY.chamber.phaseChanged,
                collection: 'cycles',
              })
            }}
          />
        </Card>
      ) : null}
    </div>
  )
}

/**
 * The cycle tab. `GET /cycles/:id/schedule` is fetched only while this panel is
 * mounted, and the day counter is the stored start date against the server's own
 * planned end — never a client-side total.
 */
function CyclePanel({
  cycleId,
  batchId,
  startDate,
  phase,
}: {
  cycleId: string
  batchId: string | null
  startDate: string
  phase: CyclePhase | null
}): React.JSX.Element {
  const schedule = useApiResource((api) => fetchSchedule(api, cycleId), [cycleId], {
    enabled: cycleId !== '',
  })

  if (cycleId === '' || startDate === '' || phase === null) {
    return <EmptyState title={COPY.chamber.noCycle} />
  }

  const phases = schedule.data?.phases ?? []
  const planned = phases[phases.length - 1]
  const dayOfCycle = dayCountInclusive(startDate, isoDateToday())
  const cycleDays = planned === undefined ? null : dayCountInclusive(startDate, planned.end_date)

  return (
    <Card as="section" className="flex flex-col gap-3">
      <h2 className="text-lg font-semibold text-brand-700">{COPY.cycle.title}</h2>
      <p className="text-sm text-ink-2">
        {`${COPY.cycle.batch}: `}
        <Bdi className="font-semibold text-ink">{batchId ?? COPY.cycle.batchPending}</Bdi>
      </p>
      <p className="text-sm text-ink-2">
        {`${COPY.cycle.startDate}: `}
        <Bdi className="font-semibold text-ink">{formatDate(startDate)}</Bdi>
      </p>
      <p className="text-sm text-ink-2">
        {`${COPY.cycle.phase}: `}
        <span className="font-semibold text-brand-700">{COPY.phases[phase]}</span>
      </p>
      {/* Arabic words with embedded counts: an RTL run, so no `<bdi>` — the digits keep their order. */}
      <p className="text-sm font-semibold text-ink tabular-nums">
        {dayOfCycle === null || cycleDays === null
          ? COPY.common.notAvailable
          : `${COPY.chamber.currentDay} ${dayOfCycle} ${COPY.chamber.ofDays} ${cycleDays}`}
      </p>
      <div className="flex flex-wrap gap-2">
        <Link to={`/cycles/${encodeURIComponent(cycleId)}`}>
          <Button variant="secondary">{COPY.chamber.openCycle}</Button>
        </Link>
        <Link to="/cycles">
          <Button variant="ghost">{COPY.cycle.list}</Button>
        </Link>
      </div>
    </Card>
  )
}
