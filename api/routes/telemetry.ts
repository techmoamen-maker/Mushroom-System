import { createHash, randomUUID } from 'node:crypto'
import { Router } from 'express'
import { z } from 'zod'
import { writeAudit, diffChanges } from '../lib/audit'
import type { AuthContext } from '../lib/auth'
import type { ServerContext } from '../lib/context'
import { parseWriteBody } from '../lib/crud'
import { authenticateDevice, generateDeviceKey, hashDeviceKey } from '../lib/device-auth'
import { divRound } from '../lib/div-round'
import { ApiError, sendData } from '../lib/errors'
import { parseIfMatch, permissionMiddleware } from '../lib/guards'
import { asyncRoute } from '../lib/http'
import { withIdempotency } from '../lib/idempotency'
import { enforceRateLimit } from '../lib/rate-limit'
import type { ListResult } from '../lib/repo/repo'
import { deviceConfig } from '../lib/resources'
import {
  SENSOR_METRICS,
  SENSOR_UNIT_BY_METRIC,
  type SensorMetric,
} from '../../src/lib/data/schema/conventions'
import type { CycleDoc, PhaseThresholds } from '../../src/lib/data/schema'

const MAX_READINGS = 200
const MAX_RANGE_MS = 24 * 60 * 60 * 1000

const BANDS: Record<SensorMetric, { min: number; max: number }> = {
  compost_temp: { min: -20_000, max: 60_000 },
  air_temp: { min: -20_000, max: 60_000 },
  humidity: { min: 0, max: 100_000 },
  co2: { min: 0, max: 10_000_000 },
  fan_speed: { min: 0, max: 3_000_000 },
}

const readingSchema = z.object({
  metric: z.enum(SENSOR_METRICS as [SensorMetric, ...SensorMetric[]]),
  depth_cm: z.number().int().min(0).max(200).optional(),
  value_milli: z.number().int(),
  recorded_at: z.string().min(1),
})

const ingestSchema = z.object({
  readings: z.array(z.unknown()).min(1).max(MAX_READINGS),
})

const manualSchema = z.object({
  chamber_id: z.string().min(1),
  cycle_id: z.string().min(1).optional(),
  metric: z.enum(SENSOR_METRICS as [SensorMetric, ...SensorMetric[]]),
  depth_cm: z.number().int().min(0).max(200).optional(),
  value_milli: z.number().int(),
  recorded_at: z.string().min(1),
})

const chartBuckets = {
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

function prepareReading(raw: unknown, now: Date): PreparedReading | { error: string } {
  const parsed = readingSchema.safeParse(raw)
  if (!parsed.success) {
    return { error: 'VALIDATION_FAILED' }
  }
  const reading = parsed.data
  if (reading.metric === 'compost_temp' && reading.depth_cm === undefined) {
    return { error: 'DEPTH_REQUIRED' }
  }
  const recordedAt = Date.parse(reading.recorded_at)
  if (Number.isNaN(recordedAt)) {
    return { error: 'VALIDATION_FAILED' }
  }
  const band = BANDS[reading.metric]
  const outOfRange = reading.value_milli < band.min || reading.value_milli > band.max
  const skew = Math.abs(now.getTime() - recordedAt) > 10 * 60 * 1000
  return {
    metric: reading.metric,
    depth_cm: reading.metric === 'compost_temp' ? (reading.depth_cm ?? null) : null,
    value_milli: reading.value_milli,
    unit: SENSOR_UNIT_BY_METRIC[reading.metric],
    recorded_at: new Date(recordedAt).toISOString(),
    quality: outOfRange ? 'out_of_range' : skew ? 'suspect' : 'ok',
  }
}

function readingId(
  deviceId: string,
  reading: PreparedReading,
): string {
  return createHash('sha256')
    .update(`${deviceId}|${reading.metric}|${reading.depth_cm ?? ''}|${reading.recorded_at}`)
    .digest('hex')
}

async function activeCycleForChamber(
  ctx: ServerContext,
  chamberId: string,
): Promise<string | null> {
  const page = await ctx.repo.list('cycles', {
    limit: 1,
    cursor: null,
    sortField: 'start_date',
    direction: 'desc',
    filters: [
      { field: 'greenhouse_id', op: '==', value: chamberId },
      { field: 'status', op: '==', value: 'active' },
    ],
    includeDeleted: false,
  })
  const cycle = page.data[0] as (CycleDoc & { id: string }) | undefined
  return cycle?.id ?? null
}

export function telemetryRoute(ctx: ServerContext): Router {
  const router = Router()

  // ── Devices: the key is returned exactly once, then only its hash is stored ──
  router.post(
    '/devices',
    permissionMiddleware(ctx, 'masterdata.write'),
    asyncRoute(async (req, res) => {
      if (req.auth?.user.role !== 'owner') {
        throw ApiError.make('FORBIDDEN', { reason: 'owner only' })
      }
      if (ctx.devicePepper === null) {
        throw ApiError.make('INTERNAL', { field: 'DEVICE_KEY_PEPPER' })
      }
      const data = parseWriteBody(deviceConfig, req.body, 'create')
      const chamber = await ctx.repo.get('greenhouses', String(data['chamber_id']))
      if (chamber === null) {
        throw ApiError.make('NOT_FOUND', { field: 'chamber_id' })
      }
      const key = generateDeviceKey()
      const auth = req.auth as AuthContext
      const id = randomUUID()
      const stored = {
        ...data,
        key_hash: hashDeviceKey(key, ctx.devicePepper),
        last_seen_at: null,
      }
      const doc = await ctx.repo.transaction(async (tx) => {
        const created = await tx.create('devices', { id, data: stored, actor: auth.user.id })
        await writeAudit(tx, {
          at: ctx.now().toISOString(),
          actor: auth.user.id,
          action: 'create',
          collection: 'devices',
          docId: id,
          changes: diffChanges(null, { ...data, key_hash: '[redacted]' }),
          correlationId: req.correlationId,
          sessionId: auth.session.id,
        })
        return created
      })
      res.status(201).json({
        data: { ...doc, id, device_key: key, key_hash: '[server-only]' },
      })
    }),
  )

  router.post(
    '/devices/:id/rotate-key',
    permissionMiddleware(ctx, 'masterdata.write'),
    asyncRoute(async (req, res) => {
      if (req.auth?.user.role !== 'owner') {
        throw ApiError.make('FORBIDDEN', { reason: 'owner only' })
      }
      if (ctx.devicePepper === null) {
        throw ApiError.make('INTERNAL', { field: 'DEVICE_KEY_PEPPER' })
      }
      const id = req.params['id'] as string
      const auth = req.auth as AuthContext
      const key = generateDeviceKey()
      const updated = await ctx.repo.transaction(async (tx) => {
        const current = await tx.get('devices', id)
        if (current === null) {
          throw ApiError.make('NOT_FOUND')
        }
        const next = await tx.update(
          'devices',
          id,
          { key_hash: hashDeviceKey(key, ctx.devicePepper as string) },
          current['rev'] as number,
          auth.user.id,
        )
        await writeAudit(tx, {
          at: ctx.now().toISOString(),
          actor: auth.user.id,
          action: 'update',
          collection: 'devices',
          docId: id,
          changes: { key_hash: { from: '[redacted]', to: '[redacted]' } },
          correlationId: req.correlationId,
          sessionId: auth.session.id,
        })
        return next
      })
      sendData(res, { ...updated, id, device_key: key, key_hash: '[server-only]' })
    }),
  )

  router.patch(
    '/devices/:id',
    permissionMiddleware(ctx, 'masterdata.write'),
    asyncRoute(async (req, res) => {
      if (req.auth?.user.role !== 'owner') {
        throw ApiError.make('FORBIDDEN', { reason: 'owner only' })
      }
      const id = req.params['id'] as string
      const rev = parseIfMatch(req)
      const patch = parseWriteBody(deviceConfig, req.body, 'update')
      const auth = req.auth as AuthContext
      const updated = await ctx.repo.transaction(async (tx) => {
        const current = await tx.get('devices', id)
        if (current === null) {
          throw ApiError.make('NOT_FOUND')
        }
        const next = await tx.update('devices', id, patch, rev, auth.user.id)
        await writeAudit(tx, {
          at: ctx.now().toISOString(),
          actor: auth.user.id,
          action: 'update',
          collection: 'devices',
          docId: id,
          changes: diffChanges(current, next, Object.keys(patch)),
          correlationId: req.correlationId,
          sessionId: auth.session.id,
        })
        return next
      })
      sendData(res, { ...updated, id, key_hash: '[server-only]' })
    }),
  )

  router.delete(
    '/devices/:id',
    permissionMiddleware(ctx, 'masterdata.write'),
    asyncRoute(async (req, res) => {
      if (req.auth?.user?.role !== 'owner') {
        throw ApiError.make('FORBIDDEN', { reason: 'owner only' })
      }
      const id = req.params['id'] as string
      const rev = parseIfMatch(req)
      const auth = req.auth as AuthContext
      await ctx.repo.transaction(async (tx) => {
        const current = await tx.get('devices', id)
        if (current === null) {
          throw ApiError.make('NOT_FOUND')
        }
        await tx.softDelete('devices', id, rev, auth.user.id)
        await writeAudit(tx, {
          at: ctx.now().toISOString(),
          actor: auth.user.id,
          action: 'delete',
          collection: 'devices',
          docId: id,
          correlationId: req.correlationId,
          sessionId: auth.session.id,
        })
      })
      res.status(204).end()
    }),
  )

  // ── Device ingest: no bearer token, per-device key instead ──
  router.post(
    '/telemetry/ingest',
    asyncRoute(async (req, res) => {
      const device = await authenticateDevice(ctx, req)
      // PLAN-backend.md:512 — 120 readings a minute per device on the unauthenticated lane.
      enforceRateLimit(ctx, `ingest:${device.id}`, 120, 60_000)
      const parsed = ingestSchema.safeParse(req.body)
      if (!parsed.success) {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const now = ctx.now()
      const batchId = randomUUID()
      const rejected: Array<{ index: number; code: string }> = []
      const prepared: Array<{ index: number; reading: PreparedReading }> = []
      parsed.data.readings.forEach((raw, index) => {
        const result = prepareReading(raw, now)
        if ('error' in result) {
          rejected.push({ index, code: result.error })
        } else {
          prepared.push({ index, reading: result })
        }
      })
      const cycleId = await activeCycleForChamber(ctx, device.chamber_id)

      let accepted = 0
      await ctx.repo.transaction(async (tx) => {
        for (const { index, reading } of prepared) {
          const id = readingId(device.id, reading)
          const existing = await tx.get('sensor_readings', id)
          if (existing !== null) {
            rejected.push({ index, code: 'DUPLICATE' })
            continue
          }
          await tx.create('sensor_readings', {
            id,
            actor: device.id,
            data: {
              chamber_id: device.chamber_id,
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
            },
          })
          accepted += 1
        }
        await writeAudit(tx, {
          at: now.toISOString(),
          actor: `device:${device.id}`,
          action: 'device_ingest',
          collection: 'sensor_readings',
          docId: batchId,
          changes: { accepted: { from: null, to: accepted } },
          result: rejected.length > 0 ? 'failed' : 'ok',
          correlationId: req.correlationId,
        })
      })

      res.json({ accepted, rejected })
    }),
  )

  router.post(
    '/telemetry/manual',
    permissionMiddleware(ctx, 'telemetry.manual'),
    asyncRoute(async (req, res) => {
      const parsed = manualSchema.safeParse(req.body)
      if (!parsed.success) {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const prepared = prepareReading(parsed.data, ctx.now())
      if ('error' in prepared) {
        throw ApiError.make('VALIDATION_FAILED', { reason: prepared.error })
      }
      const auth = req.auth as AuthContext
      const result = await withIdempotency(ctx, req, req.body, async () => {
        const created = await ctx.repo.transaction(async (tx) => {
          const id = randomUUID()
          const chamber = await tx.get('greenhouses', parsed.data.chamber_id)
          if (chamber === null) {
            throw ApiError.make('NOT_FOUND', { field: 'chamber_id' })
          }
          const cycleId =
            parsed.data.cycle_id ?? (await activeCycleForChamber(ctx, parsed.data.chamber_id))
          const data = {
            chamber_id: parsed.data.chamber_id,
            cycle_id: cycleId,
            metric: prepared.metric,
            depth_cm: prepared.depth_cm,
            value_milli: prepared.value_milli,
            unit: prepared.unit,
            source: 'manual',
            is_manual_override: true,
            device_id: null,
            recorded_at: prepared.recorded_at,
            received_at: ctx.now().toISOString(),
            quality: prepared.quality,
            ingest_batch_id: randomUUID(),
          }
          const doc = await tx.create('sensor_readings', { id, data, actor: auth.user.id })
          await writeAudit(tx, {
            at: ctx.now().toISOString(),
            actor: auth.user.id,
            action: 'create',
            collection: 'sensor_readings',
            docId: id,
            changes: diffChanges(null, data),
            correlationId: req.correlationId,
            sessionId: auth.session.id,
          })
          return { ...doc, id }
        })
        return { status: 201, body: { data: created } }
      })
      if (result.replayed) {
        res.setHeader('Idempotent-Replay', 'true')
      }
      res.status(result.replayed ? 200 : result.status).json(result.body)
    }),
  )

  // ── Chart: read-time buckets, never a stored aggregate ──
  router.get(
    '/chambers/:id/telemetry',
    permissionMiddleware(ctx, 'telemetry.read'),
    asyncRoute(async (req, res) => {
      const chamberId = req.params['id'] as string
      const metric = req.query['metric']
      if (typeof metric !== 'string' || !SENSOR_METRICS.includes(metric as SensorMetric)) {
        throw ApiError.make('VALIDATION_FAILED', { field: 'metric' })
      }
      const fromRaw = req.query['from']
      const toRaw = req.query['to']
      if (typeof fromRaw !== 'string' || typeof toRaw !== 'string') {
        throw ApiError.make('VALIDATION_FAILED', { field: 'from' })
      }
      const from = Date.parse(fromRaw)
      const to = Date.parse(toRaw)
      if (Number.isNaN(from) || Number.isNaN(to) || to <= from) {
        throw ApiError.make('VALIDATION_FAILED', { field: 'from' })
      }
      if (to - from > MAX_RANGE_MS) {
        throw ApiError.make('RANGE_TOO_LARGE', { max_hours: 24 })
      }
      const bucketName = req.query['bucket'] ?? '1h'
      if (typeof bucketName !== 'string' || !(bucketName in chartBuckets)) {
        throw ApiError.make('VALIDATION_FAILED', { field: 'bucket' })
      }
      const bucketMs = chartBuckets[bucketName as keyof typeof chartBuckets]
      if (Math.ceil((to - from) / bucketMs) > 288) {
        throw ApiError.make('VALIDATION_FAILED', { field: 'bucket', max: 288 })
      }
      const includeManual = req.query['include_manual'] !== 'false'

      const readings: Array<Record<string, unknown>> = []
      let cursor: string | null = null
      for (;;) {
        const page: ListResult<Record<string, unknown>> = await ctx.repo.list('sensor_readings', {
          limit: 200,
          cursor,
          sortField: 'recorded_at',
          direction: 'asc',
          filters: [
            { field: 'chamber_id', op: '==', value: chamberId },
            { field: 'metric', op: '==', value: metric },
            { field: 'recorded_at', op: '>=', value: new Date(from).toISOString() },
            { field: 'recorded_at', op: '<=', value: new Date(to).toISOString() },
          ],
          includeDeleted: false,
        })
        readings.push(...page.data)
        cursor = page.next_cursor
        if (cursor === null) {
          break
        }
      }

      const buckets = new Map<
        number,
        { min: number; max: number; sum: number; count: number; manual: number }
      >()
      for (const reading of readings) {
        if (!includeManual && reading['is_manual_override'] === true) {
          continue
        }
        const ts = Date.parse(String(reading['recorded_at']))
        const bucketStart = Math.floor(ts / bucketMs) * bucketMs
        const value = reading['value_milli'] as number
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

      const cycleId = await activeCycleForChamber(ctx, chamberId)
      const limits = await phaseLimits(ctx, cycleId)
      res.json({ buckets: out, limits })
    }),
  )

  router.get(
    '/alerts',
    permissionMiddleware(ctx, 'alerts.read'),
    asyncRoute(async (_req, res) => {
      const chambers = await ctx.repo.list('greenhouses', {
        limit: 200,
        cursor: null,
        sortField: 'created_at',
        direction: 'asc',
        filters: [],
        includeDeleted: false,
      })
      const alerts: Array<Record<string, unknown>> = []
      for (const chamber of chambers.data) {
        const chamberId = String((chamber as Record<string, unknown>)['id'])
        const cycleId = await activeCycleForChamber(ctx, chamberId)
        if (cycleId === null) {
          continue
        }
        for (const metric of ['air_temp', 'humidity', 'co2'] as const) {
          // A typed reading is announced, not treated as probe data (PLAN-backend.md:875).
          const manual = await ctx.repo.list('sensor_readings', {
            limit: 1,
            cursor: null,
            sortField: 'recorded_at',
            direction: 'desc',
            filters: [
              { field: 'chamber_id', op: '==', value: chamberId },
              { field: 'metric', op: '==', value: metric },
              { field: 'is_manual_override', op: '==', value: true },
            ],
            includeDeleted: false,
          })
          const latestManual = manual.data[0]
          if (latestManual !== undefined) {
            alerts.push({
              type: 'manual_override_present',
              chamber_id: chamberId,
              metric,
              value_milli: latestManual['value_milli'],
              recorded_at: latestManual['recorded_at'],
            })
          }
        }
        const limits = await phaseLimits(ctx, cycleId)
        if (limits === null) {
          continue
        }
        for (const metric of ['air_temp', 'humidity', 'co2'] as const) {
          const page = await ctx.repo.list('sensor_readings', {
            limit: 2,
            cursor: null,
            sortField: 'recorded_at',
            direction: 'desc',
            filters: [
              { field: 'chamber_id', op: '==', value: chamberId },
              { field: 'metric', op: '==', value: metric },
              { field: 'is_manual_override', op: '==', value: false },
            ],
            includeDeleted: false,
          })
          if (page.data.length < 2) {
            continue
          }
          const values = page.data.map((doc) => doc['value_milli'] as number)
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
          const outside = (v: number): boolean =>
            (min !== null && v < min) || (max !== null && v > max)
          if (values.every(outside)) {
            alerts.push({
              type: 'env_deviation',
              chamber_id: chamberId,
              metric,
              values,
              limits: { min, max },
            })
          }
        }
      }
      sendData(res, alerts)
    }),
  )

  return router
}

async function phaseLimits(
  ctx: ServerContext,
  cycleId: string | null,
): Promise<PhaseThresholds | null> {
  if (cycleId === null) {
    return null
  }
  const cycle = await ctx.repo.get('cycles', cycleId)
  if (cycle === null) {
    return null
  }
  const thresholds = await ctx.repo.get('settings', 'thresholds')
  if (thresholds === null) {
    return null
  }
  const phase = String(cycle['current_phase'])
  const entry = thresholds[phase]
  return (entry as PhaseThresholds | undefined) ?? null
}
