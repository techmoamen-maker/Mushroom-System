import { httpRouter } from 'convex/server'
import { httpAction } from './_generated/server'
import { internal } from './_generated/api'
import {
  apiPath,
  authenticateRequest,
  bodyCapFor,
  bodyTooLarge,
  clientHashes,
  correlationId,
  errorResponse,
  jsonResponse,
  matchResource,
  optionsResponse,
  parseIfMatch,
  pathAndQuery,
  readJsonBody,
  type HandlerResult,
} from './gateway'
import { ApiError, serializeError, type SerializedError } from './lib/errors'
import { sha256Hex } from './lib/crypto'
import { parseSensorPacket } from './lib/sensor_packet'
import { isIdString, isPinCode } from './lib/validate'
import {
  handleSpecialDelete,
  handleSpecialGet,
  handleSpecialPatch,
  handleSpecialPost,
} from './special_routes'

const http = httpRouter()

function reply(result: HandlerResult, correlation: string, request: Request): Response {
  if ('error' in result) {
    return errorResponse(result.error, correlation, request)
  }
  return jsonResponse(result.body ?? null, result.status, correlation, result.headers, request)
}

async function runSafely(
  request: Request,
  correlation: string,
  fn: () => Promise<HandlerResult>,
): Promise<Response> {
  try {
    return reply(await fn(), correlation, request)
  } catch (err) {
    if (!(err instanceof ApiError)) {
      console.error('unhandled api error', err)
    }
    return errorResponse(serializeError(err), correlation, request)
  }
}

http.route({
  pathPrefix: '/api/',
  method: 'OPTIONS',
  handler: httpAction(async (_ctx, request) => optionsResponse(request)),
})

http.route({
  pathPrefix: '/api/',
  method: 'GET',
  handler: httpAction(async (ctx, request) => {
    const correlation = correlationId()
    return await runSafely(request, correlation, async () => {
      const { path, params } = pathAndQuery(request)
      const sub = apiPath(path)
      if (sub === null) {
        return { error: { code: 'NOT_FOUND' } }
      }

      if (sub === '/health' || sub === '/health/') {
        const result = await ctx.runQuery(internal.data.health, {})
        if (!result.ok) {
          return { error: result.error }
        }
        return { status: 200, body: { data: result.value } }
      }

      if (sub === '/auth/users' || sub === '/auth/users/') {
        const { ipHash } = clientHashes(request)
        const limited = await ctx.runMutation(internal.auth.enforceRateLimit, {
          key: sha256Hex(`auth-users:${ipHash}`),
          limit: 30,
          windowMs: 60_000,
        })
        if (!limited.ok) {
          return { error: limited.error }
        }
        const users = await ctx.runQuery(internal.auth.listLockUsers, {})
        return {
          status: 200,
          body: { data: users, refresh_hint_ms: 30_000 },
        }
      }

      const auth = await authenticateRequest(ctx, request)
      if (!auth.ok) {
        return { error: auth.error }
      }

      if (sub === '/environment/live' || sub === '/environment/live/') {
        const result = await ctx.runQuery(internal.telemetry_ops.latestEnvironment, {
          userId: auth.auth.userId,
          role: auth.auth.role,
        })
        if (!result.ok) {
          return { error: result.error }
        }
        return { status: 200, body: result.value }
      }

      if (sub === '/room-thresholds' || sub === '/room-thresholds/') {
        const result = await ctx.runQuery(internal.telemetry_ops.listRoomThresholds, {
          userId: auth.auth.userId,
          role: auth.auth.role,
        })
        if (!result.ok) {
          return { error: result.error }
        }
        return { status: 200, body: result.value }
      }

      if (sub === '/auth/session' || sub === '/auth/session/') {
        return {
          status: 200,
          body: {
            data: {
              user: auth.auth.user,
              expires_at: auth.auth.expiresAt,
            },
          },
        }
      }

      if (sub.startsWith('/sync/')) {
        const collection = sub.slice('/sync/'.length).replace(/\/$/, '')
        const sinceRaw = params['since'] ?? '1970-01-01T00:00:00.000Z'
        if (Number.isNaN(Date.parse(sinceRaw))) {
          return { error: { code: 'VALIDATION_FAILED', details: { field: 'since' } } }
        }
        const limit = params['limit'] === undefined ? 200 : Number(params['limit'])
        const result = await ctx.runQuery(internal.data.sync, {
          userId: auth.auth.userId,
          role: auth.auth.role,
          collection,
          since: sinceRaw,
          cursor: params['cursor'] ?? null,
          limit,
          nowIso: new Date().toISOString(),
        })
        if (!result.ok) {
          return { error: result.error }
        }
        return {
          status: 200,
          body: result.value,
        }
      }

      const special = await handleSpecialGet(ctx, sub, params, auth.auth)
      if (special !== null) {
        return special
      }

      const matched = matchResource(sub)
      if (matched === null) {
        return { error: { code: 'NOT_FOUND' } }
      }
      if (matched.id === null) {
        const result = await ctx.runQuery(internal.data.list, {
          userId: auth.auth.userId,
          role: auth.auth.role,
          segment: matched.segment,
          params,
        })
        if (!result.ok) {
          return { error: result.error }
        }
        return { status: 200, body: result.value }
      }
      const id = decodeURIComponent(matched.id)
      const result = await ctx.runQuery(internal.data.get, {
        userId: auth.auth.userId,
        role: auth.auth.role,
        segment: matched.segment,
        id,
      })
      if (!result.ok) {
        return { error: result.error }
      }
      return { status: 200, body: { data: result.value } }
    })
  }),
})

http.route({
  pathPrefix: '/api/',
  method: 'POST',
  handler: httpAction(async (ctx, request) => {
    const correlation = correlationId()
    return await runSafely(request, correlation, async () => {
      const { path } = pathAndQuery(request)
      const sub = apiPath(path)
      if (sub === null) {
        return { error: { code: 'NOT_FOUND' } }
      }
      if (bodyTooLarge(request, path)) {
        return { error: { code: 'PAYLOAD_TOO_LARGE' } }
      }
      const parsed = await readJsonBody(request, bodyCapFor(path))
      if (!parsed.ok) {
        if (parsed.tooLarge === true) {
          return { error: { code: 'PAYLOAD_TOO_LARGE' } }
        }
        return { error: { code: 'VALIDATION_FAILED' } }
      }
      const body = (parsed.body ?? {}) as Record<string, unknown>

      if (sub === '/store' || sub === '/store/') {
        return { error: { code: 'LEGACY_STORE_RETIRED' } }
      }

      /**
       * The ESP32 lane. It is deliberately unauthenticated at the session layer: the
       * packet carries its own device key, which the mutation verifies against
       * `devices.key_hash` (hashed at rest, constant-time compare). Validation happens
       * here so a malformed packet is a 400 before any database work.
       */
      if (sub === '/sensors/readings' || sub === '/sensors/readings/') {
        const packet = parseSensorPacket(parsed.body)
        if (!packet.ok) {
          return { error: { code: 'VALIDATION_FAILED', details: { field: packet.field, reason: packet.reason } } }
        }
        const ingested = await ctx.runMutation(internal.telemetry_ops.ingestPacket, {
          deviceId: packet.packet.deviceId,
          apiKey: packet.packet.apiKey,
          temperature: packet.packet.temperature,
          humidity: packet.packet.humidity,
          co2: packet.packet.co2,
          recordedAt: packet.packet.recordedAt,
          correlationId: correlation,
        })
        if (!ingested.ok) {
          return { error: ingested.error }
        }
        return { status: 200, body: ingested.value }
      }

      if (sub === '/telemetry/ingest' || sub === '/telemetry/ingest/') {
        const header = request.headers.get('x-device-key')
        const deviceKey = header === null || header.trim() === '' ? null : header.trim()
        const ingested = await ctx.runMutation(internal.telemetry_ops.ingest, {
          deviceKey,
          body: parsed.body,
          correlationId: correlation,
        })
        if (!ingested.ok) {
          return { error: ingested.error }
        }
        return { status: 200, body: ingested.value }
      }

      if (sub === '/auth/login' || sub === '/auth/login/') {
        if (!isIdString(body['user_id']) || !isPinCode(body['pin'])) {
          return { error: { code: 'VALIDATION_FAILED' } }
        }
        const { ipHash, uaHash } = clientHashes(request)
        const result = await ctx.runAction(internal.auth_node.login, {
          userId: body['user_id'],
          pin: body['pin'],
          ipHash,
          uaHash,
          correlationId: correlation,
          device: body['device'] === true,
        })
        if (!result.ok) {
          return { error: result.error as SerializedError }
        }
        return { status: 200, body: { data: result.value } }
      }

      const auth = await authenticateRequest(ctx, request)
      if (!auth.ok) {
        return { error: auth.error }
      }

      if (sub === '/room-thresholds' || sub === '/room-thresholds/') {
        const result = await ctx.runMutation(internal.telemetry_ops.upsertRoomThreshold, {
          userId: auth.auth.userId,
          role: auth.auth.role,
          body,
          correlationId: correlation,
        })
        if (!result.ok) {
          return { error: result.error }
        }
        return { status: result.value.status, body: result.value.body }
      }

      if (sub === '/auth/logout' || sub === '/auth/logout/') {
        const result = await ctx.runMutation(internal.auth.logout, {
          userId: auth.auth.userId,
          sessionId: auth.auth.sessionId,
          at: new Date().toISOString(),
          correlationId: correlation,
        })
        if (!result.ok) {
          return { error: result.error }
        }
        return { status: 204 }
      }

      if (sub === '/auth/pin' || sub === '/auth/pin/') {
        const token = request.headers.get('authorization')?.slice('Bearer '.length).trim() ?? ''
        const current = body['current_pin']
        const next = body['new_pin']
        if (!isPinCode(current) || !isPinCode(next)) {
          return { error: { code: 'VALIDATION_FAILED' } }
        }
        const { ipHash, uaHash } = clientHashes(request)
        const result = await ctx.runAction(internal.auth_node.changePin, {
          token,
          currentPin: current,
          newPin: next,
          ipHash,
          uaHash,
          correlationId: correlation,
        })
        if (!result.ok) {
          return { error: result.error as SerializedError }
        }
        return { status: 204 }
      }

      const special = await handleSpecialPost(ctx, sub, body, request, auth.auth, correlation)
      if (special !== null) {
        return special
      }

      const matched = matchResource(sub)
      if (matched === null || matched.id !== null) {
        return { error: { code: 'NOT_FOUND' } }
      }
      const result = await ctx.runMutation(internal.data.create, {
        userId: auth.auth.userId,
        role: auth.auth.role,
        segment: matched.segment,
        body,
        idempotencyKey: request.headers.get('idempotency-key'),
        correlationId: correlation,
      })
      if (!result.ok) {
        return { error: result.error }
      }
      const headers: Record<string, string> = result.value.replayed
        ? { 'idempotent-replay': 'true' }
        : {}
      return {
        status: result.value.replayed ? 200 : result.value.status,
        body: result.value.body,
        headers,
      }
    })
  }),
})

http.route({
  pathPrefix: '/api/',
  method: 'PATCH',
  handler: httpAction(async (ctx, request) => {
    const correlation = correlationId()
    return await runSafely(request, correlation, async () => {
      const { path } = pathAndQuery(request)
      const sub = apiPath(path)
      if (sub === null) {
        return { error: { code: 'NOT_FOUND' } }
      }
      if (bodyTooLarge(request, path)) {
        return { error: { code: 'PAYLOAD_TOO_LARGE' } }
      }
      const parsed = await readJsonBody(request, bodyCapFor(path))
      if (!parsed.ok) {
        if (parsed.tooLarge === true) {
          return { error: { code: 'PAYLOAD_TOO_LARGE' } }
        }
        return { error: { code: 'VALIDATION_FAILED' } }
      }
      const auth = await authenticateRequest(ctx, request)
      if (!auth.ok) {
        return { error: auth.error }
      }
      const special = await handleSpecialPatch(
        ctx,
        sub,
        (parsed.body ?? {}) as Record<string, unknown>,
        request,
        auth.auth,
        correlation,
      )
      if (special !== null) {
        return special
      }
      const matched = matchResource(sub)
      if (matched === null || matched.id === null) {
        return { error: { code: 'NOT_FOUND' } }
      }
      const ifMatch = parseIfMatch(request)
      if (!ifMatch.ok) {
        return { error: { code: 'VALIDATION_FAILED', details: { field: 'If-Match', reason: 'required' } } }
      }
      const result = await ctx.runMutation(internal.data.update, {
        userId: auth.auth.userId,
        role: auth.auth.role,
        segment: matched.segment,
        id: decodeURIComponent(matched.id),
        body: parsed.body,
        expectedRev: ifMatch.rev,
        correlationId: correlation,
      })
      if (!result.ok) {
        return { error: result.error }
      }
      return { status: 200, body: { data: result.value } }
    })
  }),
})

http.route({
  pathPrefix: '/api/',
  method: 'DELETE',
  handler: httpAction(async (ctx, request) => {
    const correlation = correlationId()
    return await runSafely(request, correlation, async () => {
      const { path } = pathAndQuery(request)
      const sub = apiPath(path)
      if (sub === null) {
        return { error: { code: 'NOT_FOUND' } }
      }
      const auth = await authenticateRequest(ctx, request)
      if (!auth.ok) {
        return { error: auth.error }
      }
      const special = await handleSpecialDelete(ctx, sub, request, auth.auth, correlation)
      if (special !== null) {
        return special
      }
      const matched = matchResource(sub)
      if (matched === null || matched.id === null) {
        return { error: { code: 'NOT_FOUND' } }
      }
      const ifMatch = parseIfMatch(request)
      if (!ifMatch.ok) {
        return { error: { code: 'VALIDATION_FAILED', details: { field: 'If-Match', reason: 'required' } } }
      }
      const result = await ctx.runMutation(internal.data.remove, {
        userId: auth.auth.userId,
        role: auth.auth.role,
        segment: matched.segment,
        id: decodeURIComponent(matched.id),
        expectedRev: ifMatch.rev,
        correlationId: correlation,
      })
      if (!result.ok) {
        return { error: result.error }
      }
      return { status: 204 }
    })
  }),
})

export default http
