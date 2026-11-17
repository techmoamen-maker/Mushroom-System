import { v } from 'convex/values'
import { internalMutation, internalQuery } from './_generated/server'
import type { MutationCtx } from './_generated/server'
import { activeCycleForChamber, findById, listAll, phaseLimitsForCycle } from './lib/aggregate'
import { diffChanges, writeAudit } from './lib/audit'
import { completeDoc, findRowByAppId, genericDb, withoutSystemFields, type GenericDb } from './lib/db'
import { newId, sha256Hex } from './lib/crypto'
import {
  GROWTH_STAGES,
  PACKET_BANDS,
  PACKET_METRICS,
  parseSensorPacket,
  packetReadings,
  readingStatus,
  roomStatus,
  stageForPhase,
  thresholdSetFromPhase,
  thresholdSetFromRow,
  type GrowthStage,
  type MetricStatus,
  type ThresholdSet,
} from './lib/sensor_packet'
import {
  authenticateDevice,
  devicePepper,
  generateDeviceKey,
  hashDeviceKey,
} from './lib/device_auth'
import { ApiError } from './lib/errors'
import { parseWriteBody } from './lib/fields'
import { requirePermission, requireOwner, type AuthUser } from './lib/guards'
import { withIdempotency } from './lib/idempotency'
import { divRound } from './lib/money'
import { deviceConfig } from './lib/resources'
import type { ResourceConfig } from './lib/fields'
import { guard, resultValidator } from './lib/result'
import { SENSOR_METRICS, SENSOR_UNIT_BY_METRIC } from '../src/lib/data/schema/conventions'
import type { UserRole } from './lib/constants'

type SensorMetric = (typeof SENSOR_METRICS)[number]

const MAX_READINGS = 200
/** The chart ceiling grew from one day to one week with the 7-day chip; 168 hourly buckets stays under 288. */
const MAX_RANGE_MS = 7 * 24 * 60 * 60 * 1000
const MAX_RANGE_HOURS = MAX_RANGE_MS / (60 * 60 * 1000)
/** A node that posts every 60 s never needs more than this; it caps a runaway/replayed firmware. */
const MAX_PACKETS_PER_MINUTE = 30
const DEVICE_CODE_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/

async function assertDeviceCodeAvailable(
  db: GenericDb,
  code: string | null,
  exceptDeviceId: string | null,
): Promise<void> {
  if (code === null) {
    return
  }
  if (!DEVICE_CODE_PATTERN.test(code)) {
    throw ApiError.make('VALIDATION_FAILED', { field: 'device_code', reason: 'INVALID_FORMAT' })
  }
  const rows = await listAll(db, 'devices', [])
  const clash = rows.find(
    (row) =>
      row['device_code'] === code &&
      row['id'] !== exceptDeviceId &&
      (row['deleted_at'] === null || row['deleted_at'] === undefined),
  )
  if (clash !== undefined) {
    throw ApiError.make('VALIDATION_FAILED', { field: 'device_code', reason: 'DUPLICATE' })
  }
}

function normalizedDeviceCode(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return null
  }
  return raw.trim()
}

const roleValidator = v.union(
  v.literal('owner'),
  v.literal('supervisor'),
  v.literal('harvesting_lead'),
  v.literal('storekeeper'),
  v.literal('accountant'),
)

const outcomeValidator = v.object({
  status: v.number(),
  body: v.any(),
  replayed: v.boolean(),
})

const BANDS: Record<SensorMetric, { min: number; max: number }> = {
  compost_temp: { min: -20_000, max: 60_000 },
  air_temp: { min: -20_000, max: 60_000 },
  humidity: { min: 0, max: 100_000 },
  co2: { min: 0, max: 10_000_000 },
  fan_speed: { min: 0, max: 3_000_000 },
}

const CHART_BUCKETS = {
  '5m': 5 * 60 * 1000,
  '15m': 15 * 60 * 1000,
  '1h': 60 * 60 * 1000,
} as const

interface PreparedReading {
  metric: SensorMetric
  depth_cm: number | null
  value_milli: number
  unit: string
  recorded_at: string
  quality: 'ok' | 'suspect' | 'out_of_range'
}

function authFrom(args: { userId: string; role: string }): AuthUser {
  return { id: args.userId, name: '', role: args.role as UserRole, permissions: [] }
}

function isSensorMetric(value: unknown): value is SensorMetric {
  return typeof value === 'string' && (SENSOR_METRICS as readonly string[]).includes(value)
}

function prepareReading(raw: unknown, now: Date): PreparedReading | { error: string } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { error: 'VALIDATION_FAILED' }
  }
  const reading = raw as Record<string, unknown>
  if (!isSensorMetric(reading['metric'])) {
    return { error: 'VALIDATION_FAILED' }
  }
  const depth = reading['depth_cm']
  if (
    depth !== undefined &&
    (typeof depth !== 'number' || !Number.isInteger(depth) || depth < 0 || depth > 200)
  ) {
    return { error: 'VALIDATION_FAILED' }
  }
  const value = reading['value_milli']
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    return { error: 'VALIDATION_FAILED' }
  }
  const recordedRaw = reading['recorded_at']
  if (typeof recordedRaw !== 'string' || recordedRaw.length === 0) {
    return { error: 'VALIDATION_FAILED' }
  }
  if (reading['metric'] === 'compost_temp' && depth === undefined) {
    return { error: 'DEPTH_REQUIRED' }
  }
  const recordedAt = Date.parse(recordedRaw)
  if (Number.isNaN(recordedAt)) {
    return { error: 'VALIDATION_FAILED' }
  }
  const band = BANDS[reading['metric']]
  const outOfRange = value < band.min || value > band.max
  const skew = Math.abs(now.getTime() - recordedAt) > 10 * 60 * 1000
  return {
    metric: reading['metric'],
    depth_cm: reading['metric'] === 'compost_temp' ? ((depth as number | undefined) ?? null) : null,
    value_milli: value,
    unit: SENSOR_UNIT_BY_METRIC[reading['metric']],
    recorded_at: new Date(recordedAt).toISOString(),
    quality: outOfRange ? 'out_of_range' : skew ? 'suspect' : 'ok',
  }
}

function readingId(deviceId: string, reading: PreparedReading): string {
  return sha256Hex(
    `${deviceId}|${reading.metric}|${reading.depth_cm ?? ''}|${reading.recorded_at}`,
  )
}

async function enforceIngestRateLimit(
  ctx: MutationCtx,
  key: string,
  limit: number,
  windowMs: number,
): Promise<void> {
  const now = Date.now()
  const db = genericDb(ctx)
  const row = await findRowByAppId(db, 'rate_limits', key)
  const hits =
    row === null
      ? []
      : ((row.doc['hits'] as number[] | undefined) ?? []).filter((at) => at > now - windowMs)
  if (hits.length >= limit) {
    const oldest = hits[0] ?? now
    throw ApiError.make('RATE_LIMITED', {
      retry_after_ms: Math.max(0, oldest + windowMs - now),
    })
  }
  hits.push(now)
  if (row === null) {
    await db.insert('rate_limits', {
      id: key,
      hits,
      updated_at: new Date(now).toISOString(),
    })
  } else {
    await db.patch('rate_limits', row.docId, {
      hits,
      updated_at: new Date(now).toISOString(),
    })
  }
}

async function requireOwnerRole(args: { userId: string; role: string }): Promise<AuthUser> {
  const auth = authFrom(args)
  requirePermission(auth, 'masterdata.write')
  requireOwner(auth)
  return auth
}

async function requireChamber(db: GenericDb, chamberId: string): Promise<void> {
  const rows = await listAll(db, 'greenhouses', [
    { field: 'id', op: '==', value: chamberId },
  ])
  if (rows.length === 0) {
    throw ApiError.make('NOT_FOUND', { field: 'chamber_id' })
  }
}

function deviceResponse(
  doc: Record<string, unknown>,
  key: string,
): Record<string, unknown> {
  return { ...withoutSystemFields(doc), device_key: key, key_hash: '[server-only]' }
}

export const createDevice = internalMutation({
  args: {
    userId: v.string(),
    role: roleValidator,
    body: v.any(),
    correlationId: v.string(),
  },
  returns: resultValidator(outcomeValidator),
  handler: async (ctx, args) => {
    return await guard(async () => {
      const auth = await requireOwnerRole(args)
      if (devicePepper() === null) {
        throw ApiError.make('INTERNAL', { field: 'DEVICE_KEY_PEPPER' })
      }
      const data = parseWriteBody(deviceConfig as ResourceConfig, args.body, 'create')
      const db = genericDb(ctx)
      const deviceCode = normalizedDeviceCode(data['device_code'])
      data['device_code'] = deviceCode
      await requireChamber(db, String(data['chamber_id']))
      await assertDeviceCodeAvailable(db, deviceCode, null)
      const key = generateDeviceKey()
      const id = newId()
      const nowIso = new Date().toISOString()
      const stored = {
        ...completeDoc('devices', {
          ...data,
          key_hash: hashDeviceKey(key, devicePepper() as string),
          last_seen_at: null,
        }),
        id,
        created_at: nowIso,
        created_by: auth.id,
        updated_at: nowIso,
        updated_by: auth.id,
        rev: 1,
        deleted_at: null,
      }
      await db.insert('devices', stored)
      await writeAudit(ctx, {
        at: nowIso,
        actor: auth.id,
        action: 'create',
        collection: 'devices',
        docId: id,
        changes: diffChanges(null, { ...data, key_hash: '[redacted]' }),
        correlationId: args.correlationId,
      })
      return {
        status: 201,
        body: { data: deviceResponse(stored, key) },
        replayed: false,
      }
    })
  },
})

export const rotateDeviceKey = internalMutation({
  args: {
    userId: v.string(),
    role: roleValidator,
    id: v.string(),
    correlationId: v.string(),
  },
  returns: resultValidator(outcomeValidator),
  handler: async (ctx, args) => {
    return await guard(async () => {
      const auth = await requireOwnerRole(args)
      if (devicePepper() === null) {
        throw ApiError.make('INTERNAL', { field: 'DEVICE_KEY_PEPPER' })
      }
      const key = generateDeviceKey()
      const db = genericDb(ctx)
      const row = await findRowByAppId(db, 'devices', args.id)
      if (row === null) {
        throw ApiError.make('NOT_FOUND')
      }
      const current = row.doc
      if (current['deleted_at'] !== null && current['deleted_at'] !== undefined) {
        throw ApiError.make('NOT_FOUND')
      }
      const nowIso = new Date().toISOString()
      const currentRev = typeof current['rev'] === 'number' ? current['rev'] : 1
      const next = {
        ...current,
        key_hash: hashDeviceKey(key, devicePepper() as string),
        updated_at: nowIso,
        updated_by: auth.id,
        rev: currentRev + 1,
      }
      await db.patch('devices', row.docId, {
        key_hash: next.key_hash,
        updated_at: nowIso,
        updated_by: auth.id,
        rev: next.rev,
      })
      await writeAudit(ctx, {
        at: nowIso,
        actor: auth.id,
        action: 'update',
        collection: 'devices',
        docId: args.id,
        changes: { key_hash: { from: '[redacted]', to: '[redacted]' } },
        correlationId: args.correlationId,
      })
      return {
        status: 200,
        body: { data: deviceResponse(next, key) },
        replayed: false,
      }
    })
  },
})

export const patchDevice = internalMutation({
  args: {
    userId: v.string(),
    role: roleValidator,
    id: v.string(),
    body: v.any(),
    expectedRev: v.number(),
    correlationId: v.string(),
  },
  returns: resultValidator(outcomeValidator),
  handler: async (ctx, args) => {
    return await guard(async () => {
      const auth = await requireOwnerRole(args)
      const patch = parseWriteBody(deviceConfig as ResourceConfig, args.body, 'update')
      const db = genericDb(ctx)
      if ('device_code' in patch) {
        const code = normalizedDeviceCode(patch['device_code'])
        patch['device_code'] = code
        await assertDeviceCodeAvailable(db, code, args.id)
      }
      const row = await findRowByAppId(db, 'devices', args.id)
      if (row === null) {
        throw ApiError.make('NOT_FOUND')
      }
      const current = row.doc
      if (current['deleted_at'] !== null && current['deleted_at'] !== undefined) {
        throw ApiError.make('NOT_FOUND')
      }
      if (current['rev'] !== args.expectedRev) {
        throw ApiError.make('CONFLICT_VERSION', {
          expected: current['rev'],
          provided: args.expectedRev,
        })
      }
      const nowIso = new Date().toISOString()
      const next: Record<string, unknown> = {
        ...current,
        ...patch,
        updated_at: nowIso,
        updated_by: auth.id,
        rev: args.expectedRev + 1,
      }
      await db.patch('devices', row.docId, {
        ...patch,
        updated_at: nowIso,
        updated_by: auth.id,
        rev: args.expectedRev + 1,
      })
      await writeAudit(ctx, {
        at: nowIso,
        actor: auth.id,
        action: 'update',
        collection: 'devices',
        docId: args.id,
        changes: diffChanges(current, next, Object.keys(patch)),
        correlationId: args.correlationId,
      })
      return {
        status: 200,
        body: {
          data: {
            ...withoutSystemFields(next),
            key_hash: next['key_hash'] === null ? null : '[server-only]',
          },
        },
        replayed: false,
      }
    })
  },
})

export const deleteDevice = internalMutation({
  args: {
    userId: v.string(),
    role: roleValidator,
    id: v.string(),
    expectedRev: v.number(),
    correlationId: v.string(),
  },
  returns: resultValidator(outcomeValidator),
  handler: async (ctx, args) => {
    return await guard(async () => {
      const auth = await requireOwnerRole(args)
      const db = genericDb(ctx)
      const row = await findRowByAppId(db, 'devices', args.id)
      if (row === null) {
        throw ApiError.make('NOT_FOUND')
      }
      const current = row.doc
      if (current['deleted_at'] !== null && current['deleted_at'] !== undefined) {
        throw ApiError.make('NOT_FOUND')
      }
      if (current['rev'] !== args.expectedRev) {
        throw ApiError.make('CONFLICT_VERSION', {
          expected: current['rev'],
          provided: args.expectedRev,
        })
      }
      const nowIso = new Date().toISOString()
      await db.patch('devices', row.docId, {
        deleted_at: nowIso,
        updated_at: nowIso,
        updated_by: auth.id,
        rev: args.expectedRev + 1,
      })
      await writeAudit(ctx, {
        at: nowIso,
        actor: auth.id,
        action: 'delete',
        collection: 'devices',
        docId: args.id,
        correlationId: args.correlationId,
      })
      return { status: 204, body: null, replayed: false }
    })
  },
})

export const ingest = internalMutation({
  args: {
    deviceKey: v.union(v.string(), v.null()),
    body: v.any(),
    correlationId: v.string(),
  },
  returns: resultValidator(v.object({ accepted: v.number(), rejected: v.array(v.any()) })),
  handler: async (ctx, args) => {
    return await guard(async () => {
      const db = genericDb(ctx)
      const device = await authenticateDevice(db, args.deviceKey)
      await enforceIngestRateLimit(ctx, sha256Hex(`ingest:${device.id}`), 120, 60_000)
      const body = args.body
      if (typeof body !== 'object' || body === null || Array.isArray(body)) {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const readings = (body as Record<string, unknown>)['readings']
      if (!Array.isArray(readings) || readings.length < 1 || readings.length > MAX_READINGS) {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const now = new Date()
      const batchId = newId()
      const rejected: Array<{ index: number; code: string }> = []
      const prepared: Array<{ index: number; reading: PreparedReading }> = []
      readings.forEach((raw, index) => {
        const result = prepareReading(raw, now)
        if ('error' in result) {
          rejected.push({ index, code: result.error })
        } else {
          prepared.push({ index, reading: result })
        }
      })
      const cycle = await activeCycleForChamber(db, String(device['chamber_id']))
      const cycleId = cycle === null ? null : String(cycle['id'])
      let accepted = 0
      for (const { index, reading } of prepared) {
        const id = readingId(device.id, reading)
        const existing = await findRowByAppId(db, 'sensor_readings', id)
        if (existing !== null) {
          rejected.push({ index, code: 'DUPLICATE' })
          continue
        }
        const data = completeDoc('sensor_readings', {
          chamber_id: device['chamber_id'],
          cycle_id: cycleId,
          metric: reading.metric,
          depth_cm: reading.depth_cm,
          value_milli: reading.value_milli,
          unit: reading.unit,
          source: 'device',
          is_manual_override: false,
          device_id: device.id,
          recorded_at: reading.recorded_at,
          received_at: now.toISOString(),
          quality: reading.quality,
          ingest_batch_id: batchId,
        })
        await db.insert('sensor_readings', {
          ...data,
          id,
          created_at: now.toISOString(),
          created_by: device.id,
        })
        accepted += 1
      }
      await writeAudit(ctx, {
        at: now.toISOString(),
        actor: `device:${device.id}`,
        action: 'device_ingest',
        collection: 'sensor_readings',
        docId: batchId,
        changes: { accepted: { from: null, to: accepted } },
        result: rejected.length > 0 ? 'failed' : 'ok',
        correlationId: args.correlationId,
      })
      return { accepted, rejected }
    })
  },
})

export const manualReading = internalMutation({
  args: {
    userId: v.string(),
    role: roleValidator,
    body: v.any(),
    idempotencyKey: v.union(v.string(), v.null()),
    correlationId: v.string(),
  },
  returns: resultValidator(outcomeValidator),
  handler: async (ctx, args) => {
    return await guard(async () => {
      const auth = authFrom(args)
      requirePermission(auth, 'telemetry.manual')
      const body = args.body
      if (typeof body !== 'object' || body === null || Array.isArray(body)) {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const record = body as Record<string, unknown>
      const chamberId = record['chamber_id']
      if (typeof chamberId !== 'string' || chamberId.length === 0) {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const cycleIdInput = record['cycle_id']
      if (cycleIdInput !== undefined && (typeof cycleIdInput !== 'string' || cycleIdInput.length === 0)) {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const prepared = prepareReading(record, new Date())
      if ('error' in prepared) {
        throw ApiError.make('VALIDATION_FAILED', { reason: prepared.error })
      }
      const db = genericDb(ctx)
      return await withIdempotency(
        ctx,
        args.idempotencyKey,
        args.body,
        async () => {
          await requireChamber(db, chamberId)
          const cycle =
            typeof cycleIdInput === 'string'
              ? { id: cycleIdInput }
              : await activeCycleForChamber(db, chamberId)
          const cycleId = cycle === null ? null : String(cycle['id'])
          const id = newId()
          const nowIso = new Date().toISOString()
          const data = completeDoc('sensor_readings', {
            chamber_id: chamberId,
            cycle_id: cycleId,
            metric: prepared.metric,
            depth_cm: prepared.depth_cm,
            value_milli: prepared.value_milli,
            unit: prepared.unit,
            source: 'manual',
            is_manual_override: true,
            device_id: null,
            recorded_at: prepared.recorded_at,
            received_at: nowIso,
            quality: prepared.quality,
            ingest_batch_id: newId(),
          })
          const doc = {
            ...data,
            id,
            created_at: nowIso,
            created_by: auth.id,
          }
          await db.insert('sensor_readings', doc)
          await writeAudit(ctx, {
            at: nowIso,
            actor: auth.id,
            action: 'create',
            collection: 'sensor_readings',
            docId: id,
            changes: diffChanges(null, data),
            correlationId: args.correlationId,
          })
          return {
            status: 201,
            body: { data: { ...doc, id } },
            replayed: false,
          }
        },
        args.correlationId,
        { userId: args.userId, endpoint: 'telemetry:manual' },
      )
    })
  },
})

export const chart = internalQuery({
  args: {
    userId: v.string(),
    role: roleValidator,
    chamberId: v.string(),
    metric: v.string(),
    from: v.string(),
    to: v.string(),
    bucket: v.union(v.string(), v.null()),
    includeManual: v.boolean(),
  },
  returns: resultValidator(outcomeValidator),
  handler: async (ctx, args) => {
    return await guard(async () => {
      requirePermission(authFrom(args), 'telemetry.read')
      if (!isSensorMetric(args.metric)) {
        throw ApiError.make('VALIDATION_FAILED', { field: 'metric' })
      }
      const from = Date.parse(args.from)
      const to = Date.parse(args.to)
      if (Number.isNaN(from) || Number.isNaN(to) || to <= from) {
        throw ApiError.make('VALIDATION_FAILED', { field: 'from' })
      }
      if (to - from > MAX_RANGE_MS) {
        throw ApiError.make('RANGE_TOO_LARGE', { max_hours: MAX_RANGE_HOURS })
      }
      const bucketName = args.bucket ?? '1h'
      if (!(bucketName in CHART_BUCKETS)) {
        throw ApiError.make('VALIDATION_FAILED', { field: 'bucket' })
      }
      const bucketMs = CHART_BUCKETS[bucketName as keyof typeof CHART_BUCKETS]
      if (Math.ceil((to - from) / bucketMs) > 288) {
        throw ApiError.make('VALIDATION_FAILED', { field: 'bucket', max: 288 })
      }
      const db = genericDb(ctx)
      const readings = await listAll(db, 'sensor_readings', [
        { field: 'chamber_id', op: '==', value: args.chamberId },
        { field: 'metric', op: '==', value: args.metric },
        { field: 'recorded_at', op: '>=', value: new Date(from).toISOString() },
        { field: 'recorded_at', op: '<=', value: new Date(to).toISOString() },
      ])
      const buckets = new Map<
        number,
        { min: number; max: number; sum: number; count: number; manual: number }
      >()
      for (const reading of readings) {
        if (!args.includeManual && reading['is_manual_override'] === true) {
          continue
        }
        const value = typeof reading['value_milli'] === 'number' ? reading['value_milli'] : 0
        const ts = Date.parse(String(reading['recorded_at']))
        if (Number.isNaN(ts)) {
          continue
        }
        const bucketStart = Math.floor(ts / bucketMs) * bucketMs
        const bucket = buckets.get(bucketStart) ?? {
          min: value,
          max: value,
          sum: 0,
          count: 0,
          manual: 0,
        }
        bucket.min = Math.min(bucket.min, value)
        bucket.max = Math.max(bucket.max, value)
        bucket.sum += value
        bucket.count += 1
        if (reading['is_manual_override'] === true) {
          bucket.manual += 1
        }
        buckets.set(bucketStart, bucket)
      }
      const out = [...buckets.entries()]
        .sort((a, b) => a[0] - b[0])
        .slice(0, 288)
        .map(([start, bucket]) => ({
          t: new Date(start).toISOString(),
          min: bucket.min,
          max: bucket.max,
          avg: divRound(bucket.sum, bucket.count),
          count: bucket.count,
          manual_count: bucket.manual,
        }))
      const cycle = await activeCycleForChamber(db, args.chamberId)
      const limits = await phaseLimitsForCycle(db, cycle === null ? null : String(cycle['id']))
      return { status: 200, body: { buckets: out, limits }, replayed: false }
    })
  },
})

export const alerts = internalQuery({
  args: { userId: v.string(), role: roleValidator },
  returns: resultValidator(outcomeValidator),
  handler: async (ctx, args) => {
    return await guard(async () => {
      requirePermission(authFrom(args), 'alerts.read')
      const db = genericDb(ctx)
      const chambers = await listAll(db, 'greenhouses', [])
      chambers.sort((a, b) => String(a['created_at']).localeCompare(String(b['created_at'])))
      const out: Array<Record<string, unknown>> = []
      for (const chamber of chambers.slice(0, 200)) {
        const chamberId = String(chamber['id'])
        const cycle = await activeCycleForChamber(db, chamberId)
        if (cycle === null) {
          continue
        }
        const cycleId = String(cycle['id'])
        for (const metric of ['air_temp', 'humidity', 'co2'] as const) {
          const manualRows = await listAll(db, 'sensor_readings', [
            { field: 'chamber_id', op: '==', value: chamberId },
            { field: 'metric', op: '==', value: metric },
            { field: 'is_manual_override', op: '==', value: true },
          ])
          manualRows.sort((a, b) =>
            String(b['recorded_at']).localeCompare(String(a['recorded_at'])),
          )
          const latestManual = manualRows[0]
          if (latestManual !== undefined) {
            out.push({
              type: 'manual_override_present',
              chamber_id: chamberId,
              metric,
              value_milli: latestManual['value_milli'],
              recorded_at: latestManual['recorded_at'],
            })
          }
        }
        const limits = await phaseLimitsForCycle(db, cycleId)
        if (limits === null) {
          continue
        }
        for (const metric of ['air_temp', 'humidity', 'co2'] as const) {
          const rows = await listAll(db, 'sensor_readings', [
            { field: 'chamber_id', op: '==', value: chamberId },
            { field: 'metric', op: '==', value: metric },
            { field: 'is_manual_override', op: '==', value: false },
          ])
          rows.sort((a, b) => String(b['recorded_at']).localeCompare(String(a['recorded_at'])))
          if (rows.length < 2) {
            continue
          }
          const values = rows
            .slice(0, 2)
            .map((row) => (typeof row['value_milli'] === 'number' ? row['value_milli'] : 0))
          const min =
            metric === 'air_temp'
              ? limits.air_temp_min_milli
              : metric === 'humidity'
                ? limits.humidity_min_milli
                : null
          const max =
            metric === 'air_temp'
              ? limits.air_temp_max_milli
              : metric === 'humidity'
                ? limits.humidity_max_milli
                : limits.co2_max_milli
          const outside = (value: number): boolean =>
            (min !== null && value < min) || (max !== null && value > max)
          if (values.every(outside)) {
            out.push({
              type: 'env_deviation',
              chamber_id: chamberId,
              metric,
              values,
              limits: { min, max },
            })
          }
        }
      }
      return { status: 200, body: { data: out }, replayed: false }
    })
  },
})

const NO_THRESHOLDS: ThresholdSet = {
  temperature: { min: null, max: null },
  humidity: { min: null, max: null },
  co2: { min: null, max: null },
}

/**
 * `POST /api/sensors/readings` — the ESP32 lane.
 *
 * The packet carries the key in its body (firmware-friendly), so this authenticates
 * with the same `devices.key_hash` + pepper + constant-time compare the header lane
 * uses. The plaintext key is never stored, and the readable `deviceId` must match the
 * device row's `device_code` so a stolen key cannot post under another room's name.
 *
 * One packet becomes three `sensor_readings` rows (air_temp / humidity / co2), which is
 * what every chart, alert and sync page already reads. `recordedAt` is optional and
 * untrusted: absent means server time; more than 10 minutes off is stored as `suspect`.
 */
export const ingestPacket = internalMutation({
  args: {
    deviceId: v.string(),
    apiKey: v.string(),
    temperature: v.number(),
    humidity: v.number(),
    co2: v.number(),
    recordedAt: v.union(v.string(), v.null()),
    correlationId: v.string(),
  },
  returns: resultValidator(outcomeValidator),
  handler: async (ctx, args) => {
    return await guard(async () => {
      const db = genericDb(ctx)
      const device = await authenticateDevice(db, args.apiKey)
      const expectedCode = typeof device['device_code'] === 'string' ? device['device_code'] : null
      if (expectedCode !== null && expectedCode !== args.deviceId.trim()) {
        throw ApiError.make('DEVICE_UNAUTHORIZED', { field: 'deviceId' })
      }
      await enforceIngestRateLimit(
        ctx,
        sha256Hex(`sensor-packet:${device.id}`),
        MAX_PACKETS_PER_MINUTE,
        60_000,
      )

      const parsed = parseSensorPacket({
        deviceId: args.deviceId,
        apiKey: args.apiKey,
        temperature: args.temperature,
        humidity: args.humidity,
        co2: args.co2,
        recordedAt: args.recordedAt,
      })
      if (!parsed.ok) {
        throw ApiError.make('VALIDATION_FAILED', { field: parsed.field, reason: parsed.reason })
      }

      const now = new Date()
      const nowIso = now.toISOString()
      const batchId = newId()
      const readings = packetReadings(parsed.packet, now)
      const cycle = await activeCycleForChamber(db, String(device['chamber_id']))
      const cycleId = cycle === null ? null : String(cycle['id'])
      const inserted: string[] = []
      const duplicates: string[] = []

      for (const reading of readings) {
        const id = readingId(device.id, reading)
        const existing = await findRowByAppId(db, 'sensor_readings', id)
        if (existing !== null) {
          duplicates.push(reading.metric)
          continue
        }
        const data = completeDoc('sensor_readings', {
          chamber_id: device['chamber_id'],
          cycle_id: cycleId,
          metric: reading.metric,
          depth_cm: reading.depth_cm,
          value_milli: reading.value_milli,
          unit: reading.unit,
          source: 'device',
          is_manual_override: false,
          device_id: device.id,
          recorded_at: reading.recorded_at,
          received_at: nowIso,
          quality: reading.quality,
          ingest_batch_id: batchId,
        })
        await db.insert('sensor_readings', {
          ...data,
          id,
          created_at: nowIso,
          created_by: device.id,
        })
        inserted.push(reading.metric)
      }

      // A duplicate packet still proves the node is alive, so `last_seen_at` moves either way.
      const deviceRow = await findRowByAppId(db, 'devices', device.id)
      if (deviceRow !== null) {
        const currentRev = typeof deviceRow.doc['rev'] === 'number' ? (deviceRow.doc['rev'] as number) : 1
        await db.patch('devices', deviceRow.docId, {
          last_seen_at: nowIso,
          updated_at: nowIso,
          updated_by: `device:${device.id}`,
          rev: currentRev + 1,
        })
      }

      await writeAudit(ctx, {
        at: nowIso,
        actor: `device:${device.id}`,
        action: 'device_ingest',
        collection: 'sensor_readings',
        docId: batchId,
        changes: {
          accepted: { from: null, to: inserted.length },
          duplicates: { from: null, to: duplicates.length },
        },
        result: inserted.length === 0 ? 'failed' : 'ok',
        correlationId: args.correlationId,
      })

      const first = readings[0]
      return {
        status: 200,
        body: {
          data: {
            accepted: inserted.length,
            duplicates,
            metrics: inserted,
            device_id: device.id,
            device_code: expectedCode,
            chamber_id: device['chamber_id'],
            recorded_at: first === undefined ? nowIso : first.recorded_at,
            quality: first === undefined ? 'suspect' : first.quality,
          },
        },
        replayed: false,
      }
    })
  },
})

/**
 * `GET /api/environment/live` — one row per growing room with its newest reading for
 * each metric, the effective thresholds (room+stage first, legacy phase settings as
 * fallback), and an ok/warning/no-data verdict. The live screen polls this while the
 * tab is visible, so a packet that lands is on screen seconds later with no refresh.
 */
export const latestEnvironment = internalQuery({
  args: { userId: v.string(), role: roleValidator },
  returns: resultValidator(outcomeValidator),
  handler: async (ctx, args) => {
    return await guard(async () => {
      requirePermission(authFrom(args), 'telemetry.read')
      const db = genericDb(ctx)
      const chambers = await listAll(db, 'greenhouses', [])
      chambers.sort((a, b) => String(a['created_at']).localeCompare(String(b['created_at'])))
      const settings = await findById(db, 'settings', 'thresholds')
      const thresholdsRecord =
        settings === null ? null : ((settings['thresholds'] as Record<string, unknown> | null | undefined) ?? null)
      const roomThresholdRows = await listAll(db, 'room_thresholds', [])
      const out: Array<Record<string, unknown>> = []

      for (const chamber of chambers.slice(0, 200)) {
        const chamberId = String(chamber['id'])
        const cycle = await activeCycleForChamber(db, chamberId)
        const phase = cycle === null ? null : String(cycle['current_phase'])
        const stage = stageForPhase(phase)
        const roomRow =
          stage === null
            ? undefined
            : roomThresholdRows.find(
                (row) => String(row['chamber_id']) === chamberId && String(row['stage']) === stage,
              )
        const phaseRow =
          phase !== null && thresholdsRecord !== null ? thresholdsRecord[phase] : undefined
        const thresholds: ThresholdSet =
          (roomRow === undefined ? null : thresholdSetFromRow(roomRow as Record<string, unknown>)) ??
          (phaseRow === undefined ? null : thresholdSetFromPhase(phaseRow as Record<string, unknown>)) ??
          NO_THRESHOLDS

        const readings: Record<string, unknown> = {}
        const statuses: MetricStatus[] = []
        for (const metric of PACKET_METRICS) {
          const rows = await listAll(db, 'sensor_readings', [
            { field: 'chamber_id', op: '==', value: chamberId },
            { field: 'metric', op: '==', value: metric },
          ])
          rows.sort((a, b) => String(b['recorded_at']).localeCompare(String(a['recorded_at'])))
          const latest = rows[0]
          if (latest === undefined) {
            readings[metric] = null
            continue
          }
          const value = typeof latest['value_milli'] === 'number' ? latest['value_milli'] : 0
          const status = readingStatus(metric, value, thresholds)
          statuses.push(status)
          readings[metric] = {
            value_milli: value,
            recorded_at: String(latest['recorded_at']),
            quality: latest['quality'] ?? 'ok',
            source: latest['source'] ?? 'device',
            status,
          }
        }

        const devices = await listAll(db, 'devices', [
          { field: 'chamber_id', op: '==', value: chamberId },
        ])
        let lastSeen: string | null = null
        for (const device of devices) {
          const seen = device['last_seen_at']
          if (typeof seen === 'string' && (lastSeen === null || seen > lastSeen)) {
            lastSeen = seen
          }
        }
        const seenMs = lastSeen === null ? Number.NaN : Date.parse(lastSeen)
        const online = !Number.isNaN(seenMs) && Date.now() - seenMs < 5 * 60 * 1000

        out.push({
          chamber_id: chamberId,
          code: chamber['code'] ?? null,
          name: chamber['name'] ?? chamberId,
          cycle_id: cycle === null ? null : String(cycle['id']),
          phase,
          stage,
          thresholds,
          readings,
          status: roomStatus(statuses),
          last_seen_at: lastSeen,
          online,
          device_count: devices.length,
        })
      }

      return { status: 200, body: { data: out }, replayed: false }
    })
  },
})

/** `GET /api/room-thresholds` — the editable rows behind the Live Environment screen. */
export const listRoomThresholds = internalQuery({
  args: { userId: v.string(), role: roleValidator },
  returns: resultValidator(outcomeValidator),
  handler: async (ctx, args) => {
    return await guard(async () => {
      requirePermission(authFrom(args), 'telemetry.read')
      const db = genericDb(ctx)
      const rows = await listAll(db, 'room_thresholds', [])
      rows.sort(
        (a, b) =>
          String(a['chamber_id']).localeCompare(String(b['chamber_id'])) ||
          String(a['stage']).localeCompare(String(b['stage'])),
      )
      return {
        status: 200,
        body: { data: rows.map((row) => withoutSystemFields(row as Record<string, unknown>)) },
        replayed: false,
      }
    })
  },
})

/**
 * `POST /api/room-thresholds` — upsert one (room, stage) row. Owner-only, same gate as
 * device management. Values are milli-units and every pair is checked for min ≤ max and
 * for staying inside a physically plausible band, so a typo cannot silence every alert.
 */
export const upsertRoomThreshold = internalMutation({
  args: {
    userId: v.string(),
    role: roleValidator,
    body: v.any(),
    correlationId: v.string(),
  },
  returns: resultValidator(outcomeValidator),
  handler: async (ctx, args) => {
    return await guard(async () => {
      const auth = await requireOwnerRole(args)
      const body = args.body
      if (typeof body !== 'object' || body === null || Array.isArray(body)) {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const record = body as Record<string, unknown>
      const chamberId = record['chamber_id']
      if (typeof chamberId !== 'string' || chamberId === '') {
        throw ApiError.make('VALIDATION_FAILED', { field: 'chamber_id' })
      }
      const stageRaw = record['stage']
      if (typeof stageRaw !== 'string' || !(GROWTH_STAGES as readonly string[]).includes(stageRaw)) {
        throw ApiError.make('VALIDATION_FAILED', { field: 'stage' })
      }
      const stage = stageRaw as GrowthStage
      const valueFields = [
        'temp_min_milli',
        'temp_max_milli',
        'humidity_min_milli',
        'humidity_max_milli',
        'co2_min_milli',
        'co2_max_milli',
      ] as const
      const parsed: Record<string, number | null> = {}
      for (const field of valueFields) {
        const raw = record[field]
        if (raw === undefined || raw === null) {
          parsed[field] = null
          continue
        }
        if (typeof raw !== 'number' || !Number.isInteger(raw)) {
          throw ApiError.make('VALIDATION_FAILED', { field })
        }
        parsed[field] = raw
      }
      const checkPair = (minKey: string, maxKey: string, band: { min: number; max: number }): void => {
        const min = parsed[minKey] ?? null
        const max = parsed[maxKey] ?? null
        const minLimit = band.min * 1000
        const maxLimit = band.max * 1000
        if (min !== null && (min < minLimit || min > maxLimit)) {
          throw ApiError.make('VALIDATION_FAILED', { field: minKey, reason: 'OUT_OF_RANGE' })
        }
        if (max !== null && (max < minLimit || max > maxLimit)) {
          throw ApiError.make('VALIDATION_FAILED', { field: maxKey, reason: 'OUT_OF_RANGE' })
        }
        if (min !== null && max !== null && min > max) {
          throw ApiError.make('VALIDATION_FAILED', { field: minKey, reason: 'MIN_ABOVE_MAX' })
        }
      }
      checkPair('temp_min_milli', 'temp_max_milli', PACKET_BANDS.air_temp)
      checkPair('humidity_min_milli', 'humidity_max_milli', PACKET_BANDS.humidity)
      checkPair('co2_min_milli', 'co2_max_milli', PACKET_BANDS.co2)

      const db = genericDb(ctx)
      await requireChamber(db, chamberId)
      const existingRows = await listAll(db, 'room_thresholds', [
        { field: 'chamber_id', op: '==', value: chamberId },
        { field: 'stage', op: '==', value: stage },
      ])
      const existing = existingRows[0]
      const nowIso = new Date().toISOString()

      if (existing === undefined) {
        const doc = {
          id: newId(),
          ...parsed,
          chamber_id: chamberId,
          stage,
          created_at: nowIso,
          created_by: auth.id,
          updated_at: nowIso,
          updated_by: auth.id,
          rev: 1,
          deleted_at: null,
        }
        await db.insert('room_thresholds', doc)
        await writeAudit(ctx, {
          at: nowIso,
          actor: auth.id,
          action: 'create',
          collection: 'room_thresholds',
          docId: String(doc.id),
          changes: diffChanges(null, doc),
          correlationId: args.correlationId,
        })
        return { status: 201, body: { data: doc }, replayed: false }
      }

      const currentRev = typeof existing['rev'] === 'number' ? (existing['rev'] as number) : 1
      const row = await findRowByAppId(db, 'room_thresholds', String(existing['id']))
      if (row === null) {
        throw ApiError.make('NOT_FOUND')
      }
      await db.patch('room_thresholds', row.docId, {
        ...parsed,
        updated_at: nowIso,
        updated_by: auth.id,
        rev: currentRev + 1,
      })
      const next = {
        ...withoutSystemFields(row.doc as Record<string, unknown>),
        ...parsed,
        updated_at: nowIso,
        updated_by: auth.id,
        rev: currentRev + 1,
      }
      await writeAudit(ctx, {
        at: nowIso,
        actor: auth.id,
        action: 'update',
        collection: 'room_thresholds',
        docId: String(existing['id']),
        changes: diffChanges(row.doc, next, Object.keys(parsed)),
        correlationId: args.correlationId,
      })
      return { status: 200, body: { data: next }, replayed: false }
    })
  },
})
