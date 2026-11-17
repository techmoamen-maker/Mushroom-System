import { useState } from 'react'
import { COPY } from '@/src/lib/i18n'
import { GROWTH_STAGES, type GrowthStage } from '@/src/lib/data/schema/group-telemetry'
import {
  EMPTY_THRESHOLD_DRAFT,
  THRESHOLD_PLACEHOLDERS,
  findThresholdRow,
  thresholdBodyFromDraft,
  thresholdDraftFromRow,
  type ThresholdDraft,
  type ThresholdField,
} from '@/src/lib/liveEnvironment'
import { fetchRoomThresholds, postRoomThreshold, type LiveRoom, type RoomThresholdRow } from '@/src/hooks/api'
import { useApiResource } from '@/src/hooks/useApiResource'
import { useAction } from '@/src/hooks/useWrites'
import { RoleGate } from '@/src/components/primitives/RoleGate'
import { Button } from '@/src/components/primitives/Button'
import { ErrorState } from '@/src/components/primitives/ErrorState'
import { Select } from '@/src/components/primitives/Select'
import { TextField } from '@/src/components/primitives/TextField'
import { Card, SectionTitle, Skeleton } from '@/src/components/primitives/Surface'

/**
 * Owner-only editor for the per-room, per-stage bands. The six fields are the
 * grower's own units (°C / % / ppm); `thresholdBodyFromDraft` converts them to the
 * milli-units the server stores, so nobody has to type `24000` to mean 24 °C.
 */

const STAGE_OPTIONS = GROWTH_STAGES.map((stage) => ({ value: stage, label: COPY.live.stages[stage] }))

function ThresholdForm({
  chamberId,
  stage,
  row,
  onSaved,
}: {
  chamberId: string
  stage: GrowthStage
  row: RoomThresholdRow | null
  onSaved: () => void
}): React.JSX.Element {
  const action = useAction()
  const [draft, setDraft] = useState<ThresholdDraft>(() =>
    row === null ? EMPTY_THRESHOLD_DRAFT : thresholdDraftFromRow(row),
  )
  const [errors, setErrors] = useState<Partial<Record<ThresholdField, string>>>({})
  const placeholder = THRESHOLD_PLACEHOLDERS[stage]

  const set = (field: ThresholdField, value: string): void => {
    setDraft((current) => ({ ...current, [field]: value }))
  }

  const save = async (): Promise<void> => {
    const built = thresholdBodyFromDraft(chamberId, stage, draft)
    setErrors(built.errors)
    if (built.body === null) {
      return
    }
    const saved = await action.run((api) => postRoomThreshold(api, built.body as Record<string, unknown>), {
      success: COPY.live.thresholdsSaved,
      needsConnection: COPY.settings.needsConnection,
    })
    if (saved !== null) {
      onSaved()
    }
  }

  const fields: Array<{ key: ThresholdField; label: string; placeholder: string }> = [
    { key: 'tempMin', label: COPY.live.tempMin, placeholder: placeholder.tempMin },
    { key: 'tempMax', label: COPY.live.tempMax, placeholder: placeholder.tempMax },
    { key: 'humidityMin', label: COPY.live.humidityMin, placeholder: placeholder.humidityMin },
    { key: 'humidityMax', label: COPY.live.humidityMax, placeholder: placeholder.humidityMax },
    { key: 'co2Min', label: COPY.live.co2Min, placeholder: placeholder.co2Min },
    { key: 'co2Max', label: COPY.live.co2Max, placeholder: placeholder.co2Max },
  ]

  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {fields.map((field) => (
          <TextField
            key={field.key}
            id={`threshold-${field.key}`}
            label={field.label}
            value={draft[field.key]}
            placeholder={field.placeholder}
            error={errors[field.key] ?? null}
            onValueChange={(value) => set(field.key, value)}
          />
        ))}
      </div>
      <p className="text-xs text-ink-3">{COPY.live.thresholdsHint}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" loading={action.busy} onClick={() => void save()}>
          {COPY.live.saveThresholds}
        </Button>
      </div>
    </div>
  )
}

export function ThresholdsCard({ rooms }: { rooms: readonly LiveRoom[] }): React.JSX.Element {
  const thresholds = useApiResource((api) => fetchRoomThresholds(api), [])
  const [chamberId, setChamberId] = useState(() => rooms[0]?.chamber_id ?? '')
  const [stage, setStage] = useState<GrowthStage>('spawn_run')

  if (thresholds.status === 'loading') {
    return <Skeleton className="h-48 w-full" />
  }
  if (thresholds.status === 'error' || thresholds.status === 'offline') {
    return <ErrorState error={thresholds.error} onRetry={thresholds.reload} />
  }

  const roomOptions = rooms.map((room) => ({ value: room.chamber_id, label: room.name }))
  const row = findThresholdRow(thresholds.data ?? [], chamberId, stage)

  return (
    <RoleGate permission="masterdata.write">
      <Card as="section" className="flex flex-col gap-3">
        <SectionTitle id="thresholds-title">{COPY.live.thresholdsTitle}</SectionTitle>
        <div className="grid gap-3 sm:grid-cols-2">
          <Select
            id="threshold-room"
            label={COPY.live.thresholdRoom}
            required
            value={chamberId}
            options={roomOptions}
            onChange={setChamberId}
          />
          <Select
            id="threshold-stage"
            label={COPY.live.thresholdStage}
            required
            value={stage}
            options={STAGE_OPTIONS}
            onChange={(value) => {
              const picked = GROWTH_STAGES.find((candidate) => candidate === value)
              if (picked !== undefined) {
                setStage(picked)
              }
            }}
          />
        </div>
        {chamberId === '' ? null : (
          <ThresholdForm
            key={`${chamberId}:${stage}:${row?.rev ?? 0}`}
            chamberId={chamberId}
            stage={stage}
            row={row}
            onSaved={thresholds.reload}
          />
        )}
      </Card>
    </RoleGate>
  )
}
