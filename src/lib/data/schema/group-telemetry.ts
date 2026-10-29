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
