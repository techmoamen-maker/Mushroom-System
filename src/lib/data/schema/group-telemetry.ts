import type { AppendOnlyFields, SensorMetric, StoredFields } from './conventions'

export interface SensorReadingDoc extends AppendOnlyFields {
  chamber_id: string
  cycle_id: string | null
  metric: SensorMetric
  depth_cm: number | null
  value_milli: number
  unit: string
  source: 'device' | 'manual'
  is_manual_override: boolean
  device_id: string | null
  recorded_at: string
  received_at: string
  quality: 'ok' | 'suspect' | 'out_of_range'
  ingest_batch_id: string
}

export type TelemetryQuality = SensorReadingDoc['quality']

/** The grower-facing stages the Live Environment screen sets ranges for. */
export const GROWTH_STAGES = ['spawn_run', 'casing', 'pinning', 'cropping'] as const
export type GrowthStage = (typeof GROWTH_STAGES)[number]

export interface RoomThresholdDoc extends StoredFields {
  chamber_id: string
  stage: GrowthStage
  temp_min_milli: number | null
  temp_max_milli: number | null
  humidity_min_milli: number | null
  humidity_max_milli: number | null
  co2_min_milli: number | null
  co2_max_milli: number | null
}
