import { useState } from 'react'
import { Link } from 'react-router-dom'
import { COPY } from '@/src/lib/i18n'
import { formatAgo } from '@/src/lib/format'
import { fetchLiveEnvironment, type LiveRoom } from '@/src/hooks/api'
import { useApiResource } from '@/src/hooks/useApiResource'
import {
  LIVE_METRICS,
  LIVE_POLL_MS,
  liveMetricLabel,
  liveMetricUnit,
  liveValueText,
  metricStatusLabel,
  roomStatusLabel,
  stageLabel,
} from '@/src/lib/liveEnvironment'
import { Bdi } from '@/src/components/Bdi'
import { EnvironmentPanel } from '@/src/components/EnvironmentPanel'
import { ThresholdsCard } from '@/src/components/ThresholdsCard'
import { Button } from '@/src/components/primitives/Button'
import { EmptyState } from '@/src/components/primitives/EmptyState'
import { ErrorState } from '@/src/components/primitives/ErrorState'
import { Card, Chip, ScreenTitle, SectionTitle, Skeleton } from '@/src/components/primitives/Surface'

/**
 * `/environment` — the live board. It polls `GET /environment/live` every ten
 * seconds while the tab is visible (the app's real-time mechanism; the client is
 * REST + Dexie, not a Convex websocket), and every figure is the server's own latest
 * reading and verdict. Nothing is averaged or filled in beside the cards.
 */

function statusTone(room: LiveRoom): 'success' | 'warning' | 'neutral' {
  return room.status === 'warning' ? 'warning' : room.status === 'no_data' ? 'neutral' : 'success'
}

function RoomCard({ room, selected, onSelect }: { room: LiveRoom; selected: boolean; onSelect: () => void }): React.JSX.Element {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={`flex h-full flex-col gap-3 rounded-[var(--radius-card)] border bg-surface-2 p-4 text-start transition ${
        selected ? 'border-gold-500 ring-1 ring-gold-500' : 'border-line hover:border-gold-500/60'
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col">
          <span className="truncate text-base font-semibold text-ink">{room.name}</span>
          <span className="text-xs text-ink-3">
            <Bdi>{room.code ?? room.chamber_id}</Bdi>
            {' · '}
            {stageLabel(room.stage)}
          </span>
        </div>
        <Chip tone={statusTone(room)}>{roomStatusLabel(room.status)}</Chip>
      </div>

      <div className="grid grid-cols-3 gap-2">
        {LIVE_METRICS.map((metric) => {
          const reading = room.readings[metric]
          const out = reading !== null && reading.status !== 'ok'
          return (
            <div key={metric} className="flex flex-col gap-1 rounded-[var(--radius-field)] bg-surface-2 p-2">
              <span className="text-xs text-ink-3">{liveMetricLabel(metric)}</span>
              <span className={`text-lg font-semibold tabular-nums ${out ? 'text-danger' : 'text-ink'}`}>
                {reading === null ? COPY.live.noData : <Bdi>{liveValueText(metric, reading.value_milli)}</Bdi>}
              </span>
              <span className="text-xs text-ink-3">
                {liveMetricUnit(metric)}
                {reading === null || reading.status === 'ok' ? '' : ` · ${metricStatusLabel(reading.status)}`}
              </span>
            </div>
          )
        })}
      </div>

      <div className="mt-auto flex flex-wrap items-center justify-between gap-2 text-xs text-ink-3">
        <span className="inline-flex items-center gap-1">
          <span
            aria-hidden="true"
            className={`inline-block size-2 rounded-full ${room.online ? 'bg-success' : 'bg-ink-3'}`}
          />
          {room.online ? COPY.live.online : COPY.live.offline}
        </span>
        <span>
          {COPY.live.deviceCount}: <Bdi className="tabular-nums">{room.device_count}</Bdi>
        </span>
        {room.last_seen_at === null ? null : (
          <span>
            {COPY.live.lastSeen}: <Bdi>{formatAgo(room.last_seen_at)}</Bdi>
          </span>
        )}
      </div>
    </button>
  )
}

export function EnvironmentScreen(): React.JSX.Element {
  const live = useApiResource((api) => fetchLiveEnvironment(api), [], {
    pollMs: LIVE_POLL_MS,
    isEmpty: (rooms) => rooms.length === 0,
  })
  const [selected, setSelected] = useState<string | null>(null)
  const rooms = live.data ?? []
  const activeId =
    selected !== null && rooms.some((room) => room.chamber_id === selected)
      ? selected
      : (rooms[0]?.chamber_id ?? null)
  const active = rooms.find((room) => room.chamber_id === activeId) ?? null
  const warnings = rooms.filter((room) => room.status === 'warning')

  if (live.status === 'loading') {
    return (
      <div className="flex flex-col gap-4" role="status" aria-label={COPY.common.loading}>
        <Skeleton className="h-8 w-48" />
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 3 }, (_, index) => (
            <Skeleton key={index} className="h-48 w-full" />
          ))}
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <ScreenTitle subtitle={COPY.live.subtitle}>{COPY.live.title}</ScreenTitle>
      <p className="text-xs text-ink-3">{COPY.live.refreshNote}</p>

      {live.status === 'error' || live.status === 'offline' ? (
        <ErrorState error={live.error} onRetry={live.reload} />
      ) : rooms.length === 0 ? (
        <EmptyState
          title={COPY.live.noRooms}
          action={
            <Link to="/greenhouses">
              <Button variant="secondary">{COPY.live.goDevices}</Button>
            </Link>
          }
        />
      ) : (
        <>
          {warnings.length === 0 ? null : (
            <div role="alert" className="rounded-[var(--radius-field)] bg-warning-soft px-3 py-2 text-sm font-semibold text-warning">
              {COPY.live.warningBanner}{' '}
              <Bdi>{warnings.map((room) => room.name).join(' · ')}</Bdi>
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {rooms.map((room) => (
              <RoomCard
                key={room.chamber_id}
                room={room}
                selected={room.chamber_id === activeId}
                onSelect={() => setSelected(room.chamber_id)}
              />
            ))}
          </div>

          {active === null ? null : (
            <Card as="section" className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <SectionTitle id="live-chart-title">{COPY.live.chartTitle}</SectionTitle>
                <span className="text-sm font-semibold text-ink">{active.name}</span>
              </div>
              <EnvironmentPanel chamberId={active.chamber_id} />
            </Card>
          )}

          <ThresholdsCard rooms={rooms} />
        </>
      )}
    </div>
  )
}
