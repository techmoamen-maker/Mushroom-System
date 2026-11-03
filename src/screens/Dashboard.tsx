import { Link } from 'react-router-dom'
import { COPY } from '@/src/lib/i18n'
import { ALERTS_POLL_MS } from '@/src/lib/alerts'
import { integerText, kgFromGrams, moneyEgp, percentFromBp } from '@/src/lib/format'
import { forecastChamber, type ChamberRow, type CycleRow } from '@/src/lib/chambers'
import { defaultReportRange } from '@/src/lib/reportModel'
import { fetchAlerts, fetchForecast, fetchKpis, type HarvestForecast } from '@/src/hooks/api'
import { useApiResource, type ResourceStatus } from '@/src/hooks/useApiResource'
import { useCollection } from '@/src/hooks/useRecords'
import { useSession } from '@/src/hooks/useSession'
import { Bdi } from '@/src/components/Bdi'
import { AlertsCard } from '@/src/components/AlertsCard'
import { ChamberStrip } from '@/src/components/ChamberStrip'
import { ScreenTitle, Skeleton } from '@/src/components/primitives/Surface'
import { EmptyState } from '@/src/components/primitives/EmptyState'
import { ErrorState } from '@/src/components/primitives/ErrorState'
import { StatCard } from '@/src/components/primitives/StatCard'

/**
 * `/` — PLAN §4.2. Every number here is a field the server returned; this screen
 * adds nothing, averages nothing and divides nothing (FE-5). The date chip is a
 * query parameter for the server, not a client-side filter.
 */
const GRID = 'grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3'

function forecastHint(status: ResourceStatus, data: HarvestForecast | null): string {
  if (status === 'loading') {
    return COPY.common.loading
  }
  if (data === null) {
    return status === 'offline' ? COPY.states.offlineBanner : COPY.states.errorGeneric
  }
  if (data.reason === 'INSUFFICIENT_HISTORY') {
    return COPY.dash.forecastInsufficient
  }
  return `${COPY.dash.confidence[data.confidence]} — ${COPY.dash.forecastBasis} ${data.basis_days}`
}

export function DashboardScreen(): React.JSX.Element {
  const session = useSession()
  const { from, to } = defaultReportRange()
  const kpis = useApiResource((api) => fetchKpis(api, from, to), [from, to])
  const alerts = useApiResource((api) => fetchAlerts(api), [], {
    isEmpty: (rows) => rows.length === 0,
    pollMs: ALERTS_POLL_MS,
  })
  const chambers = useCollection<ChamberRow>('greenhouses')
  const cycles = useCollection<CycleRow>('cycles')
  const cropping = forecastChamber(chambers.rows, cycles.rows)
  // §6.4: the forecast card sends the farmer to the weigh-in sheet for the batch it names.
  const croppingBatch =
    cropping === null
      ? null
      : (cycles.rows.find((cycle) => cycle.greenhouse_id === cropping.id && cycle.status === 'active')?.batch_id ??
        null)
  // The server forecasts one chamber at a time, so the card asks about the single
  // chamber that is in harvesting right now — never an average of several.
  const forecast = useApiResource((api) => fetchForecast(api, cropping?.id ?? ''), [cropping?.id ?? null], {
    enabled: session.canAny(['reports.read']) && cropping !== null,
  })
  const data = kpis.data

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <ScreenTitle subtitle={session.user?.name ?? null}>{COPY.dash.title}</ScreenTitle>
        <Bdi className="text-xs text-ink-3">{`${from} → ${to}`}</Bdi>
      </div>

      {kpis.status === 'offline' ? (
        <p role="status" className="rounded-[var(--radius-field)] bg-info-soft px-3 py-2 text-sm font-semibold text-info">
          {`${COPY.common.offlineCached} — ${COPY.states.errorSaved}`}
        </p>
      ) : null}

      {kpis.status === 'loading' ? (
        <div className={GRID}>
          {Array.from({ length: 6 }, (_, index) => (
            <Skeleton key={index} className="h-28 w-full" />
          ))}
        </div>
      ) : kpis.status === 'error' ? (
        <ErrorState error={kpis.error} onRetry={kpis.reload} />
      ) : data === null ? (
        <EmptyState title={COPY.dash.empty} />
      ) : (
        <section aria-label={COPY.dash.title} className={GRID}>
          <StatCard title={COPY.dash.revenue} value={moneyEgp(data.revenue_piastres)} />
          <StatCard title={COPY.dash.expenses} value={moneyEgp(data.expenses_piastres)} />
          <StatCard
            title={COPY.dash.margin}
            hint={COPY.dash.marginHint}
            value={moneyEgp(data.margin_piastres)}
            tone={data.margin_piastres < 0 ? 'negative' : 'neutral'}
          />
          <StatCard title={COPY.dash.netWeight} hint={COPY.common.kg} value={kgFromGrams(data.net_weight_g)} />
          <StatCard
            title={COPY.dash.biological}
            hint={data.be_bp === null ? COPY.dash.beMissing : COPY.dash.biologicalHint}
            value={data.be_bp === null ? null : percentFromBp(data.be_bp)}
          />
          <StatCard title={COPY.dash.cyclesInWindow} hint={COPY.dash.cyclesHint} value={`${data.cycles.length}`} />
        </section>
      )}

      <section aria-label={COPY.dash.chambersStrip} className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold text-ink-2">{COPY.dash.chambersStrip}</h2>
        <ChamberStrip chambers={chambers.rows} cycles={cycles.rows} loading={chambers.loading} />
      </section>

      <AlertsCard alerts={alerts} chambers={chambers.rows} />

      {cropping === null ? (
        <p className="text-sm text-ink-2">{COPY.dash.forecastNoChamber}</p>
      ) : (
        <div className={GRID}>
          <StatCard
            title={`${COPY.dash.forecast48} — ${COPY.dash.forecastFor}`}
            hint={forecastHint(forecast.status, forecast.data)}
            value={
              forecast.data === null || forecast.data.kg_48h === null
                ? null
                : `${integerText(forecast.data.kg_48h)} ${COPY.common.kg}`
            }
            loading={forecast.status === 'loading'}
            footer={
              <div className="flex flex-wrap items-center gap-2">
                <Bdi className="text-xs text-ink-3">{cropping.code}</Bdi>
                <Link
                  to={croppingBatch === null ? '/harvest' : `/harvest?batch=${encodeURIComponent(croppingBatch)}`}
                  className="inline-flex min-h-[var(--size-touch)] items-center rounded-[var(--radius-field)] px-2 text-xs font-semibold text-brand-700 hover:bg-brand-50"
                >
                  {COPY.harvest.title}
                </Link>
              </div>
            }
          />
        </div>
      )}

      {kpis.stale ? <p className="text-xs text-ink-3">{COPY.states.errorSaved}</p> : null}
    </div>
  )
}
