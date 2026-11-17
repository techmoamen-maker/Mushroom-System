import { milliValue } from '@/src/lib/format'
import { COPY } from '@/src/lib/i18n'
import { SENSOR_UNIT_BY_METRIC } from '@/src/lib/data/schema/conventions'
import { GROWTH_STAGES, type GrowthStage } from '@/src/lib/data/schema/group-telemetry'
import type { LiveMetricKey, LiveMetricStatus, LiveRoomStatus, RoomThresholdRow } from '@/src/hooks/api'

/**
 * The Live Environment screen's data rules. Everything here is pure: the screen polls
 * `GET /environment/live` and only formats or parses what the server already judged,
 * so a UI test can pin the thresholds contract without a network.
 */

/** A sensor posts every 60 s; ten seconds keeps the screen current without burning data. */
export const LIVE_POLL_MS = 10_000

export const LIVE_METRICS: readonly LiveMetricKey[] = ['air_temp', 'humidity', 'co2']

export function liveMetricLabel(metric: LiveMetricKey): string {
  return metric === 'air_temp' ? COPY.live.temperature : metric === 'humidity' ? COPY.live.humidity : COPY.live.co2
}

export function liveMetricUnit(metric: LiveMetricKey): string {
  return SENSOR_UNIT_BY_METRIC[metric]
}

/** Temperatures and RH read to one decimal; CO₂ is a whole ppm figure. */
export function liveValueText(metric: LiveMetricKey, valueMilli: number): string {
  return milliValue(valueMilli, metric === 'co2' ? 0 : 1)
}

export function metricStatusLabel(status: LiveMetricStatus): string {
  return status === 'low' ? COPY.live.statusLow : status === 'high' ? COPY.live.statusHigh : COPY.live.statusOk
}

export function roomStatusLabel(status: LiveRoomStatus): string {
  return status === 'warning' ? COPY.live.roomWarning : status === 'no_data' ? COPY.live.roomNoData : COPY.live.roomOk
}

export function stageLabel(stage: GrowthStage | null): string {
  return stage === null ? COPY.common.notAvailable : COPY.live.stages[stage]
}

export function metricValue(room: { readings: Record<LiveMetricKey, { value_milli: number } | null> }, metric: LiveMetricKey): number | null {
  return room.readings[metric]?.value_milli ?? null
}

export interface ThresholdDraft {
  tempMin: string
  tempMax: string
  humidityMin: string
  humidityMax: string
  co2Min: string
  co2Max: string
}

export type ThresholdField = keyof ThresholdDraft

export const EMPTY_THRESHOLD_DRAFT: ThresholdDraft = {
  tempMin: '',
  tempMax: '',
  humidityMin: '',
  humidityMax: '',
  co2Min: '',
  co2Max: '',
}

/** Typical mushroom-room guidance, shown as placeholders — never saved unless the owner presses save. */
export const THRESHOLD_PLACEHOLDERS: Record<GrowthStage, ThresholdDraft> = {
  spawn_run: { tempMin: '22', tempMax: '25', humidityMin: '90', humidityMax: '95', co2Min: '', co2Max: '5000' },
  casing: { tempMin: '22', tempMax: '25', humidityMin: '85', humidityMax: '92', co2Min: '', co2Max: '3000' },
  pinning: { tempMin: '14', tempMax: '18', humidityMin: '85', humidityMax: '92', co2Min: '', co2Max: '1200' },
  cropping: { tempMin: '15', tempMax: '18', humidityMin: '85', humidityMax: '90', co2Min: '', co2Max: '1200' },
}

function milliToText(value: number | null): string {
  return value === null ? '' : String(value / 1000)
}

/** Loads an existing (room, stage) row into the six text fields, in display units. */
export function thresholdDraftFromRow(row: RoomThresholdRow | null): ThresholdDraft {
  if (row === null) {
    return EMPTY_THRESHOLD_DRAFT
  }
  return {
    tempMin: milliToText(row.temp_min_milli),
    tempMax: milliToText(row.temp_max_milli),
    humidityMin: milliToText(row.humidity_min_milli),
    humidityMax: milliToText(row.humidity_max_milli),
    co2Min: milliToText(row.co2_min_milli),
    co2Max: milliToText(row.co2_max_milli),
  }
}

export function findThresholdRow(
  rows: readonly RoomThresholdRow[],
  chamberId: string,
  stage: GrowthStage,
): RoomThresholdRow | null {
  return rows.find((row) => row.chamber_id === chamberId && row.stage === stage) ?? null
}

function parseOne(raw: string): number | null | 'invalid' {
  const text = raw.trim()
  if (text === '') {
    return null
  }
  const value = Number(text)
  return Number.isFinite(value) ? value : 'invalid'
}

export interface ThresholdBuild {
  errors: Partial<Record<ThresholdField, string>>
  body: Record<string, unknown> | null
}

/**
 * Validates the six fields in display units and converts to the server's milli-units.
 * Blank means "no bound" — that is how a room with only an upper CO₂ limit is stored.
 */
export function thresholdBodyFromDraft(
  chamberId: string,
  stage: GrowthStage,
  draft: ThresholdDraft,
): ThresholdBuild {
  const errors: Partial<Record<ThresholdField, string>> = {}
  const keys: ThresholdField[] = [
    'tempMin',
    'tempMax',
    'humidityMin',
    'humidityMax',
    'co2Min',
    'co2Max',
  ]
  const values: Partial<Record<ThresholdField, number | null>> = {}
  for (const key of keys) {
    const parsed = parseOne(draft[key])
    if (parsed === 'invalid') {
      errors[key] = COPY.live.thresholdInvalid
      continue
    }
    values[key] = parsed
  }
  const pair = (minKey: ThresholdField, maxKey: ThresholdField): void => {
    const min = values[minKey] ?? null
    const max = values[maxKey] ?? null
    if (min !== null && max !== null && min > max) {
      errors[minKey] = COPY.live.thresholdError
      errors[maxKey] = COPY.live.thresholdError
    }
  }
  pair('tempMin', 'tempMax')
  pair('humidityMin', 'humidityMax')
  pair('co2Min', 'co2Max')
  if (Object.keys(errors).length > 0) {
    return { errors, body: null }
  }
  const milli = (key: ThresholdField): number | null => {
    const value = values[key] ?? null
    return value === null ? null : Math.round(value * 1000)
  }
  return {
    errors,
    body: {
      chamber_id: chamberId,
      stage,
      temp_min_milli: milli('tempMin'),
      temp_max_milli: milli('tempMax'),
      humidity_min_milli: milli('humidityMin'),
      humidity_max_milli: milli('humidityMax'),
      co2_min_milli: milli('co2Min'),
      co2_max_milli: milli('co2Max'),
    },
  }
}

export function isGrowthStage(value: string): value is GrowthStage {
  return (GROWTH_STAGES as readonly string[]).includes(value)
}

/** The endpoint the firmware must POST to, built from the same deploy variable the client uses. */
export function sensorEndpointUrl(): string {
  const site = import.meta.env.VITE_CONVEX_SITE_URL
  const origin =
    typeof site === 'string' && site.trim() !== ''
      ? site.trim().replace(/\/+$/, '')
      : (globalThis.location?.origin ?? '')
  return `${origin}/api/sensors/readings`
}
