/**
 * The wire format an ESP32 sensor node sends to `POST /api/sensors/readings`, and the
 * pure translation into the farm's own telemetry rows.
 *
 * Deliberately free of Convex imports: the HTTP action validates the payload with
 * `parseSensorPacket`, the mutation re-validates it before writing, and the unit
 * tests exercise both without a deployment. `sensor_readings` stores one row per
 * metric in milli-units (24.5 °C -> 24_500), because every chart, alert and sync page
 * in the app already reads that shape — the packet is simply fanned out to three
 * rows instead of inventing a second reading table.
 */

export type GrowthStage = 'spawn_run' | 'casing' | 'pinning' | 'cropping'

export const GROWTH_STAGES: readonly GrowthStage[] = ['spawn_run', 'casing', 'pinning', 'cropping']

export type SensorMetricKey = 'air_temp' | 'humidity' | 'co2'

export const PACKET_METRICS: readonly SensorMetricKey[] = ['air_temp', 'humidity', 'co2']

export const METRIC_UNIT: Record<SensorMetricKey, string> = {
  air_temp: '°C',
  humidity: '%',
  co2: 'ppm',
}

/** The safe physical bands a mushroom-room probe can report. Outside is a bad sensor, not a reading. */
export const PACKET_BANDS: Record<SensorMetricKey, { min: number; max: number }> = {
  air_temp: { min: -20, max: 60 },
  humidity: { min: 0, max: 100 },
  co2: { min: 0, max: 20_000 },
}

/** A reading whose clock is further than this from the server's is stored but tagged `suspect`. */
export const MAX_CLOCK_SKEW_MS = 10 * 60 * 1000

export interface SensorPacket {
  deviceId: string
  apiKey: string
  temperature: number
  humidity: number
  co2: number
  recordedAt: string | null
}

export type PacketParseResult =
  | { ok: true; packet: SensorPacket }
  | { ok: false; field: string; reason: string }

const DEVICE_CODE_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * Unit conversion for physical measurements (not currency): the farm stores telemetry
 * scaled by 1000, so 24.5 °C becomes 24500 in `sensor_readings`.
 */
function toMilli(value: number): number {
  return Math.round(value * 1000)
}

/**
 * Validates the JSON body exactly as the firmware sends it. `recordedAt` is optional:
 * the node's clock is not trusted, and an absent timestamp means "when the server
 * received it".
 */
export function parseSensorPacket(raw: unknown): PacketParseResult {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, field: 'body', reason: 'OBJECT_REQUIRED' }
  }
  const body = raw as Record<string, unknown>

  const deviceIdRaw = body['deviceId']
  if (typeof deviceIdRaw !== 'string' || deviceIdRaw.trim() === '') {
    return { ok: false, field: 'deviceId', reason: 'REQUIRED' }
  }
  const deviceId = deviceIdRaw.trim()
  if (!DEVICE_CODE_PATTERN.test(deviceId)) {
    return { ok: false, field: 'deviceId', reason: 'INVALID_FORMAT' }
  }

  const apiKeyRaw = body['apiKey']
  if (typeof apiKeyRaw !== 'string' || apiKeyRaw.trim() === '') {
    return { ok: false, field: 'apiKey', reason: 'REQUIRED' }
  }
  const apiKey = apiKeyRaw.trim()

  const temperature = body['temperature']
  if (!finite(temperature) || temperature < PACKET_BANDS.air_temp.min || temperature > PACKET_BANDS.air_temp.max) {
    return { ok: false, field: 'temperature', reason: 'OUT_OF_RANGE' }
  }

  const humidity = body['humidity']
  if (!finite(humidity) || humidity < PACKET_BANDS.humidity.min || humidity > PACKET_BANDS.humidity.max) {
    return { ok: false, field: 'humidity', reason: 'OUT_OF_RANGE' }
  }

  const co2 = body['co2']
  if (!finite(co2) || co2 < PACKET_BANDS.co2.min || co2 > PACKET_BANDS.co2.max) {
    return { ok: false, field: 'co2', reason: 'OUT_OF_RANGE' }
  }

  const recordedRaw = body['recordedAt']
  let recordedAt: string | null = null
  if (recordedRaw !== undefined && recordedRaw !== null) {
    if (typeof recordedRaw !== 'string' || recordedRaw.trim() === '') {
      return { ok: false, field: 'recordedAt', reason: 'INVALID_FORMAT' }
    }
    const parsed = Date.parse(recordedRaw)
    if (Number.isNaN(parsed)) {
      return { ok: false, field: 'recordedAt', reason: 'INVALID_FORMAT' }
    }
    recordedAt = new Date(parsed).toISOString()
  }

  return {
    ok: true,
    packet: { deviceId, apiKey, temperature, humidity, co2, recordedAt },
  }
}

export interface PacketReading {
  metric: SensorMetricKey
  /** The farm's storage unit: thousandths of °C / % / ppm. */
  value_milli: number
  unit: string
  recorded_at: string
  quality: 'ok' | 'suspect'
  depth_cm: null
}

/**
 * Fans one packet into the three metric rows `sensor_readings` already understands.
 * Order is fixed so the dedup id and the audit are deterministic.
 */
export function packetReadings(packet: SensorPacket, now: Date): PacketReading[] {
  const receivedAt = packet.recordedAt ?? now.toISOString()
  const recordedMs = Date.parse(receivedAt)
  const quality: 'ok' | 'suspect' =
    Number.isNaN(recordedMs) || Math.abs(now.getTime() - recordedMs) > MAX_CLOCK_SKEW_MS ? 'suspect' : 'ok'
  const values: Record<SensorMetricKey, number> = {
    air_temp: packet.temperature,
    humidity: packet.humidity,
    co2: packet.co2,
  }
  return PACKET_METRICS.map((metric) => ({
    metric,
    value_milli: toMilli(values[metric]),
    unit: METRIC_UNIT[metric],
    recorded_at: new Date(receivedAt).toISOString(),
    quality,
    depth_cm: null,
  }))
}

/**
 * The four grower-facing stages the user configures thresholds for, mapped from the
 * cycle phases the farm already uses. `rest` belongs with cropping (the flush is still
 * the commercial stage); `steam_out`/`closed` have no growing environment to guard.
 */
export function stageForPhase(phase: string | null): GrowthStage | null {
  switch (phase) {
    case 'incubation':
      return 'spawn_run'
    case 'casing':
      return 'casing'
    case 'pinning':
      return 'pinning'
    case 'harvesting':
    case 'rest':
      return 'cropping'
    default:
      return null
  }
}

export interface MetricRange {
  min: number | null
  max: number | null
}

export interface ThresholdSet {
  temperature: MetricRange
  humidity: MetricRange
  co2: MetricRange
}

export type MetricStatus = 'ok' | 'low' | 'high'

/** Compares a stored milli-value against the effective range; a null bound is no limit. */
export function readingStatus(metric: SensorMetricKey, valueMilli: number, thresholds: ThresholdSet): MetricStatus {
  const range =
    metric === 'air_temp' ? thresholds.temperature : metric === 'humidity' ? thresholds.humidity : thresholds.co2
  if (range.min !== null && valueMilli < range.min) {
    return 'low'
  }
  if (range.max !== null && valueMilli > range.max) {
    return 'high'
  }
  return 'ok'
}

export type RoomStatus = 'ok' | 'warning' | 'no_data'

/** Any present metric out of range means the room needs attention; silence is its own state. */
export function roomStatus(statuses: readonly MetricStatus[]): RoomStatus {
  if (statuses.length === 0) {
    return 'no_data'
  }
  return statuses.some((status) => status !== 'ok') ? 'warning' : 'ok'
}

export function thresholdSetFromRow(row: object | null): ThresholdSet | null {
  if (row === null) {
    return null
  }
  const source = row as Record<string, unknown>
  const num = (key: string): number | null => (typeof source[key] === 'number' ? (source[key] as number) : null)
  return {
    temperature: { min: num('temp_min_milli'), max: num('temp_max_milli') },
    humidity: { min: num('humidity_min_milli'), max: num('humidity_max_milli') },
    co2: { min: num('co2_min_milli'), max: num('co2_max_milli') },
  }
}

/** The legacy per-phase settings row uses different keys; this bridges it to the new shape. */
export function thresholdSetFromPhase(row: object | null): ThresholdSet | null {
  if (row === null) {
    return null
  }
  const source = row as Record<string, unknown>
  const num = (key: string): number | null => (typeof source[key] === 'number' ? (source[key] as number) : null)
  return {
    temperature: { min: num('air_temp_min_milli'), max: num('air_temp_max_milli') },
    humidity: { min: num('humidity_min_milli'), max: num('humidity_max_milli') },
    co2: { min: null, max: num('co2_max_milli') },
  }
}
