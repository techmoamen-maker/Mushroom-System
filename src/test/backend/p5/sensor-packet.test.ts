import { describe, expect, it } from 'vitest'
import {
  MAX_CLOCK_SKEW_MS,
  parseSensorPacket,
  packetReadings,
  readingStatus,
  roomStatus,
  stageForPhase,
  thresholdSetFromPhase,
  thresholdSetFromRow,
} from '../../../../convex/lib/sensor_packet'
import {
  thresholdBodyFromDraft,
  thresholdDraftFromRow,
  findThresholdRow,
  EMPTY_THRESHOLD_DRAFT,
} from '@/src/lib/liveEnvironment'
import type { RoomThresholdRow } from '@/src/hooks/api'

/**
 * The ESP32 wire contract and the threshold editor's arithmetic, tested without a
 * deployment. These are the two places a unit mistake (24.5 vs 24_500) or a bad
 * bound would either reject a healthy room or hide a real excursion.
 */

const NOW = new Date('2026-11-17T12:00:00.000Z')

const VALID = {
  deviceId: 'room_1',
  apiKey: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',
  temperature: 24.5,
  humidity: 88.2,
  co2: 850,
}

function row(over: Partial<RoomThresholdRow> = {}): RoomThresholdRow {
  return {
    id: 'th1',
    chamber_id: 'ch1',
    stage: 'pinning',
    temp_min_milli: 14_000,
    temp_max_milli: 18_000,
    humidity_min_milli: 85_000,
    humidity_max_milli: 92_000,
    co2_min_milli: null,
    co2_max_milli: 1_200_000,
    created_at: '2026-11-01T00:00:00.000Z',
    created_by: 'u1',
    updated_at: '2026-11-01T00:00:00.000Z',
    updated_by: 'u1',
    rev: 1,
    deleted_at: null,
    ...over,
  }
}

describe('parseSensorPacket', () => {
  it('accepts the firmware payload and normalises an ISO timestamp', () => {
    const parsed = parseSensorPacket({ ...VALID, recordedAt: '2026-11-17T11:59:00Z' })
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.packet).toEqual({
        deviceId: 'room_1',
        apiKey: VALID.apiKey,
        temperature: 24.5,
        humidity: 88.2,
        co2: 850,
        recordedAt: '2026-11-17T11:59:00.000Z',
      })
    }
  })

  it('treats an absent timestamp as server time', () => {
    const parsed = parseSensorPacket(VALID)
    expect(parsed.ok && parsed.packet.recordedAt).toBeNull()
  })

  it.each([
    ['missing device id', { ...VALID, deviceId: '' }, 'deviceId'],
    ['invalid device code characters', { ...VALID, deviceId: 'room 1!' }, 'deviceId'],
    ['missing key', { ...VALID, apiKey: '   ' }, 'apiKey'],
    ['temperature above band', { ...VALID, temperature: 61 }, 'temperature'],
    ['humidity above 100', { ...VALID, humidity: 101 }, 'humidity'],
    ['negative CO2', { ...VALID, co2: -1 }, 'co2'],
    ['NaN temperature', { ...VALID, temperature: Number.NaN }, 'temperature'],
    ['unparseable timestamp', { ...VALID, recordedAt: 'yesterday' }, 'recordedAt'],
  ])('rejects %s', (_label, payload, field) => {
    const parsed = parseSensorPacket(payload)
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) {
      expect(parsed.field).toBe(field)
    }
  })
})

describe('packetReadings', () => {
  it('fans one packet into the three metric rows in milli-units', () => {
    const parsed = parseSensorPacket(VALID)
    if (!parsed.ok) throw new Error('fixture must parse')
    const readings = packetReadings(parsed.packet, NOW)
    expect(readings.map((reading) => reading.metric)).toEqual(['air_temp', 'humidity', 'co2'])
    expect(readings.map((reading) => reading.value_milli)).toEqual([24_500, 88_200, 850_000])
    expect(readings.map((reading) => reading.unit)).toEqual(['°C', '%', 'ppm'])
    expect(readings.every((reading) => reading.quality === 'ok')).toBe(true)
    expect(readings.every((reading) => reading.recorded_at === NOW.toISOString())).toBe(true)
  })

  it('tags a stale clock as suspect instead of dropping the packet', () => {
    const parsed = parseSensorPacket({
      ...VALID,
      recordedAt: new Date(NOW.getTime() - MAX_CLOCK_SKEW_MS - 60_000).toISOString(),
    })
    if (!parsed.ok) throw new Error('fixture must parse')
    const readings = packetReadings(parsed.packet, NOW)
    expect(readings.every((reading) => reading.quality === 'suspect')).toBe(true)
  })
})

describe('stage and status rules', () => {
  it('maps the farm phases to the four grower stages', () => {
    expect(stageForPhase('incubation')).toBe('spawn_run')
    expect(stageForPhase('casing')).toBe('casing')
    expect(stageForPhase('pinning')).toBe('pinning')
    expect(stageForPhase('harvesting')).toBe('cropping')
    expect(stageForPhase('rest')).toBe('cropping')
    expect(stageForPhase('steam_out')).toBeNull()
    expect(stageForPhase(null)).toBeNull()
  })

  it('judges a reading against inclusive bounds and treats null as no limit', () => {
    const thresholds = {
      temperature: { min: 14_000, max: 18_000 },
      humidity: { min: 85_000, max: null },
      co2: { min: null, max: 1_200_000 },
    }
    expect(readingStatus('air_temp', 14_000, thresholds)).toBe('ok')
    expect(readingStatus('air_temp', 13_999, thresholds)).toBe('low')
    expect(readingStatus('air_temp', 18_001, thresholds)).toBe('high')
    expect(readingStatus('humidity', 80_000, thresholds)).toBe('low')
    expect(readingStatus('co2', 2_000_000, thresholds)).toBe('high')
  })

  it('reports warning when any present metric is out, and no_data when silent', () => {
    expect(roomStatus([])).toBe('no_data')
    expect(roomStatus(['ok', 'ok'])).toBe('ok')
    expect(roomStatus(['ok', 'high'])).toBe('warning')
  })

  it('bridges both threshold shapes', () => {
    expect(thresholdSetFromRow(row())).toEqual({
      temperature: { min: 14_000, max: 18_000 },
      humidity: { min: 85_000, max: 92_000 },
      co2: { min: null, max: 1_200_000 },
    })
    expect(
      thresholdSetFromPhase({
        air_temp_min_milli: 18_000,
        air_temp_max_milli: 22_000,
        humidity_min_milli: 80_000,
        humidity_max_milli: 92_000,
        co2_max_milli: 1_200_000,
      }),
    ).toEqual({
      temperature: { min: 18_000, max: 22_000 },
      humidity: { min: 80_000, max: 92_000 },
      co2: { min: null, max: 1_200_000 },
    })
    expect(thresholdSetFromRow(null)).toBeNull()
    expect(thresholdSetFromPhase(null)).toBeNull()
  })
})

describe('threshold editor', () => {
  it('loads milli-values back into display units', () => {
    expect(thresholdDraftFromRow(row())).toEqual({
      tempMin: '14',
      tempMax: '18',
      humidityMin: '85',
      humidityMax: '92',
      co2Min: '',
      co2Max: '1200',
    })
    expect(thresholdDraftFromRow(null)).toBe(EMPTY_THRESHOLD_DRAFT)
  })

  it('converts display units to milli and keeps blanks as null', () => {
    const built = thresholdBodyFromDraft('ch1', 'pinning', {
      tempMin: '14',
      tempMax: '18.5',
      humidityMin: '',
      humidityMax: '92',
      co2Min: '',
      co2Max: '1200',
    })
    expect(built.errors).toEqual({})
    expect(built.body).toEqual({
      chamber_id: 'ch1',
      stage: 'pinning',
      temp_min_milli: 14_000,
      temp_max_milli: 18_500,
      humidity_min_milli: null,
      humidity_max_milli: 92_000,
      co2_min_milli: null,
      co2_max_milli: 1_200_000,
    })
  })

  it('refuses a min above max and non-numeric text', () => {
    const inverted = thresholdBodyFromDraft('ch1', 'casing', {
      ...EMPTY_THRESHOLD_DRAFT,
      tempMin: '20',
      tempMax: '15',
    })
    expect(inverted.body).toBeNull()
    expect(inverted.errors.tempMin).toBeTruthy()
    const text = thresholdBodyFromDraft('ch1', 'casing', { ...EMPTY_THRESHOLD_DRAFT, humidityMax: 'high' })
    expect(text.body).toBeNull()
    expect(text.errors.humidityMax).toBeTruthy()
  })

  it('finds a row by room and stage only', () => {
    expect(findThresholdRow([row()], 'ch1', 'pinning')?.id).toBe('th1')
    expect(findThresholdRow([row()], 'ch1', 'casing')).toBeNull()
    expect(findThresholdRow([row()], 'ch2', 'pinning')).toBeNull()
  })
})
