import { Link } from 'react-router-dom'
import { COPY } from '@/src/lib/i18n'
import { alertText } from '@/src/lib/alerts'
import type { ChamberRow } from '@/src/lib/chambers'
import type { EnvAlert, EnvDeviation } from '@/src/hooks/api'
import type { Resource } from '@/src/hooks/useApiResource'
import { Bdi } from '@/src/components/Bdi'
import { Card, SectionTitle, Skeleton } from '@/src/components/primitives/Surface'
import { EmptyState } from '@/src/components/primitives/EmptyState'
import { ErrorState } from '@/src/components/primitives/ErrorState'

/**
 * Alert feed (PLAN §6.4). Every row is a door: a deviation opens the chamber it was
 * read in, a shortage opens the store. A deviation whose chamber is not cached yet is
 * a statement, not a dead link.
 */

/** `null` when the chamber is not in the cache yet: a half-known code is not a link. */
function chamberCode(chambers: readonly ChamberRow[], chamberId: string): string | null {
  return chambers.find((chamber) => chamber.id === chamberId)?.code ?? null
}

/** The §6.4 destination table, in one place. `null` = say it, do not send them anywhere. */
function destinationFor(alert: EnvAlert, code: string | null): { to: string; cta: string } | null {
  if (alert.type === 'stock_low') {
    return { to: '/inventory', cta: COPY.dash.openInventory }
  }
  if (code === null) {
    return null
  }
  return { to: `/chambers/${encodeURIComponent(code)}`, cta: COPY.dash.openChamber }
}

function AlertRow({ alert, code }: { alert: EnvAlert; code: string | null }): React.JSX.Element {
  const text = alertText(alert)
  const link = destinationFor(alert, code)
  return (
    <li className="flex flex-wrap items-center gap-2 text-sm">
      <span className="font-semibold text-warning">{text.kind}</span>
      {code === null ? null : (
        <span className="text-ink-2">
          {`${COPY.chamber.code} `}
          <Bdi>{code}</Bdi>
        </span>
      )}
      {text.metric === null ? null : <span>{text.metric}</span>}
      {text.reading === null ? null : <Bdi className="tabular-nums">{text.reading}</Bdi>}
      {text.bound === null ? null : <Bdi className="text-xs text-ink-3">{text.bound}</Bdi>}
      {alert.type === 'stock_low' ? <span className="font-semibold text-ink">{alert.name}</span> : null}
      {text.detail === null ? null : <span className="text-ink-2">{text.detail}</span>}
      {link === null ? null : (
        <Link
          to={link.to}
          className="inline-flex min-h-[var(--size-touch)] items-center rounded-[var(--radius-field)] px-2 text-xs font-semibold text-brand-700 hover:bg-brand-50"
        >
          {link.cta}
        </Link>
      )}
    </li>
  )
}

export function AlertsCard({
  alerts,
  chambers,
}: {
  alerts: Resource<EnvAlert[]>
  chambers: readonly ChamberRow[]
}): React.JSX.Element {
  const headingId = 'alerts-card-title'
  return (
    <Card as="section" className="flex flex-col gap-2">
      <SectionTitle id={headingId}>{COPY.dash.alertsCard}</SectionTitle>
      <div aria-live="polite" aria-labelledby={headingId} className="flex flex-col gap-2">
        {alerts.status === 'loading' ? (
          <>
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
          </>
        ) : alerts.status === 'error' ? (
          <ErrorState error={alerts.error} onRetry={alerts.reload} title={COPY.states.errorGeneric} />
        ) : alerts.status === 'offline' && alerts.data === null ? (
          <p className="text-sm font-semibold text-ink-2">{COPY.states.offlineBanner}</p>
        ) : alerts.data === null || alerts.data.length === 0 ? (
          <EmptyState title={COPY.dash.noAlerts} />
        ) : (
          <ul className="flex flex-col gap-2">
            {alerts.data.map((alert) => (
              <AlertRow
                key={`${alert.type}-${'chamber_id' in alert ? alert.chamber_id : alert.item_id}`}
                alert={alert}
                code={alert.type === 'stock_low' ? null : chamberCode(chambers, alert.chamber_id)}
              />
            ))}
          </ul>
        )}
      </div>
    </Card>
  )
}

/** Chamber-profile banner (§6.4): the deviations for one chamber, no card chrome. */
export function AlertBanner({ alerts }: { alerts: readonly EnvDeviation[] }): React.JSX.Element | null {
  if (alerts.length === 0) {
    return null
  }
  return (
    <ul
      role="status"
      aria-live="polite"
      className="flex flex-col gap-2 rounded-[var(--radius-card)] border border-warning bg-warning-soft p-3"
    >
      {alerts.map((alert) => (
        <AlertRow key={`${alert.type}-${alert.chamber_id}-${alert.metric}`} alert={alert} code={null} />
      ))}
    </ul>
  )
}
