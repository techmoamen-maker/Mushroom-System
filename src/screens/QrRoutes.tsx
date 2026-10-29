import { Navigate, useNavigate, useParams } from 'react-router-dom'
import { COPY } from '@/src/lib/i18n'
import { fetchChamberByCode, fetchCycleByBatch } from '@/src/hooks/api'
import { useApiResource } from '@/src/hooks/useApiResource'
import { Bdi } from '@/src/components/Bdi'
import { Button } from '@/src/components/primitives/Button'
import { EmptyState } from '@/src/components/primitives/EmptyState'
import { ErrorState } from '@/src/components/primitives/ErrorState'
import { Skeleton } from '@/src/components/primitives/Surface'

/**
 * QR deep links (PLAN §4.28). A sticker is a promise about a code, not about a
 * permission or a network, so each shell does one thing: ask the server for the code
 * it carries and hand the user to the screen that already knows how to render it.
 * Everything the resolve needs — chamber, cycle, harvest prefill — belongs to those
 * screens, never to this file.
 */

function Pending({ label }: { label: string }): React.JSX.Element {
  return (
    <div className="flex flex-col gap-3" role="status" aria-label={label}>
      <p className="text-sm font-semibold text-ink-2">{label}</p>
      <Skeleton className="h-8 w-48" />
      <Skeleton className="min-h-[var(--size-chamber-card)] w-full" />
    </div>
  )
}

/** A code the server does not answer for: say so, and give the one list that can help. */
function UnknownCode({ code, to, cta }: { code: string; to: string; cta: string }): React.JSX.Element {
  const navigate = useNavigate()
  return (
    <EmptyState
      title={COPY.qr.badCode}
      helper={<Bdi>{code}</Bdi>}
      action={
        <Button variant="secondary" onClick={() => navigate(to)}>
          {cta}
        </Button>
      }
    />
  )
}

export function ChamberDeepLinkScreen(): React.JSX.Element {
  const { code = '' } = useParams<{ code: string }>()
  const profile = useApiResource((api) => fetchChamberByCode(api, code), [code], { enabled: code !== '' })

  if (profile.status === 'loading') {
    return <Pending label={COPY.qr.openingChamber} />
  }
  if (profile.error !== null && profile.error.status === 404) {
    return <UnknownCode code={code} to="/chambers" cta={COPY.qr.chamberList} />
  }
  if (profile.status === 'error' || profile.data === null) {
    return <ErrorState error={profile.error} onRetry={profile.reload} title={COPY.states.errorGeneric} />
  }
  return <Navigate to={`/chambers/${encodeURIComponent(code)}`} replace />
}

export function CycleDeepLinkScreen(): React.JSX.Element {
  const { batchId = '' } = useParams<{ batchId: string }>()
  const cycle = useApiResource((api) => fetchCycleByBatch(api, batchId), [batchId], { enabled: batchId !== '' })

  if (cycle.status === 'loading') {
    return <Pending label={COPY.qr.openingCycle} />
  }
  if (cycle.error !== null && cycle.error.status === 404) {
    return <UnknownCode code={batchId} to="/harvest" cta={COPY.qr.harvestLog} />
  }
  if (cycle.status === 'error' || cycle.data === null) {
    return <ErrorState error={cycle.error} onRetry={cycle.reload} title={COPY.states.errorGeneric} />
  }
  // The weigh-in sheet already resolves `?batch=` to the cycle, its chamber and today (§1.4).
  return <Navigate to={`/harvest?batch=${encodeURIComponent(batchId)}`} replace />
}
