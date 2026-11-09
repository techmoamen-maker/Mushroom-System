import { useState } from 'react'
import { COPY } from '@/src/lib/i18n'
import { formatDateTime } from '@/src/lib/format'
import { SENSOR_METRICS, SENSOR_UNIT_BY_METRIC, type SensorMetric } from '@/src/lib/data/schema/conventions'
import { COMPOST_DEPTH_PRESETS } from '@/src/lib/telemetryChart'
import { postManualReading, type ManualReading } from '@/src/hooks/api'
import { useAction } from '@/src/hooks/useWrites'
import { Bdi } from '@/src/components/Bdi'
import { Button } from '@/src/components/primitives/Button'
import { FieldError } from '@/src/components/primitives/Field'
import { NumberField, parseNumberField } from '@/src/components/primitives/NumberField'
import { Select, type Option } from '@/src/components/primitives/Select'
import { Card } from '@/src/components/primitives/Surface'

/**
 * PLAN §4.4 — a farmer's own reading, straight to `POST /telemetry/manual`.
 *
 * There is no CRUD route for `sensor_readings`, so this is an action call: offline it
 * is refused with the real reason instead of a local row nobody will ever deliver
 * (Backend ask: an outbox-carriable manual-reading route). The server owns the
 * verdict on the number — it tags the reading `out_of_range`/`suspect`, and that tag
 * is what the form reports back rather than a client-side guess.
 */

const METRIC_OPTIONS: Option[] = SENSOR_METRICS.map((metric) => ({
  value: metric,
  label: COPY.metrics[metric],
}))

interface FormErrors {
  value?: string
  depth?: string
}

/** Only the server's own tag explains why a recorded number carries a warning. */
function qualityNote(reading: ManualReading): string | null {
  if (reading.quality === 'out_of_range') {
    return COPY.chamber.valueOutOfRange
  }
  return reading.quality === 'suspect' ? COPY.chamber.suspectReading : null
}

export interface ManualReadingFormProps {
  chamberId: string
  /** The chart has to refetch, or a recorded reading stays invisible until the minute turns. */
  onRecorded: () => void
}

export function ManualReadingForm({ chamberId, onRecorded }: ManualReadingFormProps): React.JSX.Element {
  const action = useAction()
  const [metric, setMetric] = useState<SensorMetric>('air_temp')
  const [value, setValue] = useState('')
  const [depth, setDepth] = useState<number | null>(null)
  const [errors, setErrors] = useState<FormErrors>({})
  const [recorded, setRecorded] = useState<ManualReading | null>(null)

  const needsDepth = metric === 'compost_temp'

  const submit = async (): Promise<void> => {
    const valueMilli = parseNumberField('weight', value)
    if (valueMilli === null) {
      setErrors({ value: COPY.chamber.errValue })
      return
    }
    if (needsDepth && depth === null) {
      setErrors({ depth: COPY.chamber.depthRequired })
      return
    }
    setErrors({})
    const created = await action.run(
      (api) =>
        postManualReading(api, {
          chamber_id: chamberId,
          metric,
          value_milli: valueMilli,
          // The route requires a timestamp; the ask is for the server to stamp it itself.
          recorded_at: new Date().toISOString(),
          ...(depth === null ? {} : { depth_cm: depth }),
        }),
      { success: COPY.chamber.manualDone, needsConnection: COPY.chamber.manualNeedsConnection },
    )
    if (created === null) {
      return
    }
    setRecorded(created)
    setValue('')
    setDepth(null)
    onRecorded()
  }

  const note = recorded === null ? null : qualityNote(recorded)

  return (
    <Card as="section" className="flex flex-col gap-3">
      <h2 className="text-lg font-semibold text-ink">{COPY.chamber.recordManual}</h2>

      <Select
        id="manual-metric"
        label={COPY.chamber.metric}
        value={metric}
        options={METRIC_OPTIONS}
        required
        onChange={(picked) => {
          const next = SENSOR_METRICS.find((candidate) => candidate === picked) ?? 'air_temp'
          setMetric(next)
          setErrors({})
        }}
      />

      <NumberField
        id="manual-value"
        mode="weight"
        label={COPY.chamber.value}
        unit={SENSOR_UNIT_BY_METRIC[metric]}
        required
        value={value}
        error={errors.value ?? null}
        onValueChange={(next) => setValue(next)}
      />

      {needsDepth ? (
        <div className="flex flex-col gap-1">
          {/* The depth is a chip group, not an input, so it gets a labelled group rather than a <label>. */}
          <span id="manual-depth-label" className="block text-sm font-semibold text-ink">
            {COPY.chamber.depth}
            <span className="ms-1 text-xs font-normal text-danger-strong">({COPY.common.required})</span>
          </span>
          <div
            role="group"
            aria-labelledby="manual-depth-label"
            aria-describedby={errors.depth === undefined ? undefined : 'manual-depth-error'}
            className="flex flex-wrap gap-2"
          >
            {COMPOST_DEPTH_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                aria-pressed={depth === preset}
                onClick={() => {
                  setDepth(preset)
                  setErrors((current) => ({ ...current, depth: undefined }))
                }}
                className={`min-h-[var(--size-touch)] min-w-[var(--size-touch)] rounded-[var(--radius-chip)] px-3 text-sm font-semibold ${
                  depth === preset ? 'bg-brand-600 text-white' : 'bg-brand-50 text-brand-900'
                }`}
              >
                {`${preset} ${COPY.chamber.depthUnit}`}
              </button>
            ))}
          </div>
          <FieldError id="manual-depth-error" message={errors.depth ?? null} />
        </div>
      ) : null}

      <Button variant="primary" block loading={action.busy} onClick={() => void submit()}>
        {COPY.chamber.record}
      </Button>

      <div aria-live="polite" className="flex flex-col gap-1">
        {recorded === null ? null : (
          <p className="text-sm font-semibold text-success">
            {`${COPY.chamber.recordedAt}: `}
            <Bdi>{formatDateTime(recorded.recorded_at)}</Bdi>
          </p>
        )}
        {note === null ? null : <p className="text-sm font-semibold text-warning">{note}</p>}
      </div>
    </Card>
  )
}
