import { internal } from './_generated/api'
import type { ActionCtx } from './_generated/server'
import type { HandlerResult, RouteAuth } from './gateway'
import { hasPermission } from './lib/constants'
import type { SerializedError } from './lib/errors'

interface Outcome {
  status: number
  body: unknown
  replayed: boolean
}

interface OpError {
  code: string
  details?: unknown
}

type OpResult<T> = { ok: true; value: T } | { ok: false; error: OpError }

const SETTING_KEYS = ['app', 'approval_limits', 'thresholds', 'allocation'] as const

function invalid(details?: Record<string, unknown>): HandlerResult {
  return {
    error: {
      code: 'VALIDATION_FAILED',
      ...(details === undefined ? {} : { details }),
    } as SerializedError,
  }
}

function failure(result: { ok: false; error: OpError }): HandlerResult {
  return { error: result.error as unknown as SerializedError }
}

function fromOutcome(result: OpResult<Outcome>): HandlerResult {
  if (!result.ok) {
    return failure(result)
  }
  const { status, body, replayed } = result.value
  if (replayed) {
    return { status: 200, body, headers: { 'idempotent-replay': 'true' } }
  }
  return { status, body }
}

function fromDoc(result: OpResult<unknown>): HandlerResult {
  if (!result.ok) {
    return failure(result)
  }
  return { status: 200, body: { data: result.value } }
}

function fromEnvelope(result: OpResult<{ status: number; body: unknown }>): HandlerResult {
  if (!result.ok) {
    return failure(result)
  }
  return { status: result.value.status, body: result.value.body }
}

function fromPlain(result: OpResult<unknown>): HandlerResult {
  if (!result.ok) {
    return failure(result)
  }
  return { status: 200, body: result.value }
}

function segments(sub: string): string[] | null {
  const trimmed = sub.endsWith('/') && sub.length > 1 ? sub.slice(0, -1) : sub
  if (!trimmed.startsWith('/')) {
    return null
  }
  try {
    return trimmed
      .slice(1)
      .split('/')
      .map((part) => decodeURIComponent(part))
  } catch {
    return null
  }
}

/** `parts.length === N` proves the index to a reader but not to the compiler, so every segment
 * read as a value goes through here. A missing segment becomes '' — a string no route literal and
 * no stored id can equal — so a guard that ever goes wrong falls through to 404, not a 500. */
function seg(parts: string[], index: number): string {
  return parts[index] ?? ''
}

function idempotencyKey(request: Request): string | null {
  return request.headers.get('idempotency-key')
}

type RevOutcome = { ok: true; rev: number } | { ok: false; error: SerializedError }

function requireRev(request: Request): RevOutcome {
  const header = request.headers.get('if-match')
  if (header === null || header === '') {
    return {
      ok: false,
      error: {
        code: 'VALIDATION_FAILED',
        details: { field: 'If-Match', reason: 'required' },
      },
    }
  }
  const cleaned = header.replace(/^W\//, '').replace(/"/g, '').trim()
  if (!/^\d+$/.test(cleaned)) {
    return { ok: false, error: { code: 'VALIDATION_FAILED', details: { field: 'If-Match' } } }
  }
  return { ok: true, rev: Number.parseInt(cleaned, 10) }
}

export async function handleSpecialGet(
  ctx: ActionCtx,
  sub: string,
  params: Record<string, string>,
  auth: RouteAuth,
): Promise<HandlerResult | null> {
  const parts = segments(sub)
  if (parts === null) {
    return null
  }
  const actor = { userId: auth.userId, role: auth.role }

  if (parts.length === 1 && parts[0] === 'users') {
    const isActiveRaw = params['is_active']
    return fromPlain(
      await ctx.runQuery(internal.admin_ops.listUsers, {
        ...actor,
        roleFilter: params['role'] ?? null,
        isActive: isActiveRaw === 'true' ? true : isActiveRaw === 'false' ? false : null,
      }),
    )
  }

  if (parts.length === 1 && parts[0] === 'settings') {
    return fromOutcome(await ctx.runQuery(internal.admin_ops.getSettings, actor))
  }

  if (parts.length === 2 && parts[0] === 'inventory' && parts[1] === 'alerts') {
    return fromEnvelope(await ctx.runQuery(internal.inventory_ops.alerts, actor))
  }

  if (parts.length === 1 && parts[0] === 'alerts') {
    return fromOutcome(await ctx.runQuery(internal.telemetry_ops.alerts, actor))
  }

  if (parts.length === 3 && parts[0] === 'petty-cash' && parts[2] === 'balance') {
    return fromOutcome(
      await ctx.runQuery(internal.finance_ops.pettyCashBalance, { ...actor, id: seg(parts, 1) }),
    )
  }

  if (parts.length === 3 && parts[0] === 'chambers' && parts[2] === 'telemetry') {
    return fromOutcome(
      await ctx.runQuery(internal.telemetry_ops.chart, {
        ...actor,
        chamberId: seg(parts, 1),
        metric: params['metric'] ?? '',
        from: params['from'] ?? '',
        to: params['to'] ?? '',
        bucket: params['bucket'] ?? null,
        includeManual: params['include_manual'] !== 'false',
      }),
    )
  }

  if (parts.length === 3 && parts[0] === 'chambers' && parts[1] === 'by-code') {
    return fromOutcome(
      await ctx.runQuery(internal.reports_ops.chamberByCode, { ...actor, code: seg(parts, 2) }),
    )
  }

  if (parts.length === 2 && parts[0] === 'dashboard' && parts[1] === 'kpis') {
    return fromOutcome(
      await ctx.runQuery(internal.reports_ops.dashboardKpis, {
        ...actor,
        from: params['from'] ?? null,
        to: params['to'] ?? null,
      }),
    )
  }

  if (parts.length === 3 && parts[0] === 'ai' && parts[1] === 'forecast' && parts[2] === 'harvest') {
    return fromOutcome(
      await ctx.runQuery(internal.reports_ops.forecastHarvest, {
        ...actor,
        chamberId: params['chamber_id'] ?? null,
      }),
    )
  }

  if (parts.length === 2 && parts[0] === 'reports' && parts[1] === 'overhead-allocation') {
    return fromOutcome(
      await ctx.runQuery(internal.reports_ops.overheadAllocation, {
        ...actor,
        period: params['period'] ?? null,
      }),
    )
  }

  if (parts.length === 2 && parts[0] === 'reports' && parts[1] === 'chambers') {
    return fromOutcome(
      await ctx.runQuery(internal.reports_ops.chambersReport, {
        ...actor,
        from: params['from'] ?? null,
        to: params['to'] ?? null,
      }),
    )
  }

  if (parts.length === 2 && parts[0] === 'reports' && parts[1] === 'waste') {
    return fromOutcome(
      await ctx.runQuery(internal.reports_ops.wasteReport, {
        ...actor,
        from: params['from'] ?? null,
        to: params['to'] ?? null,
        category: params['category'] ?? null,
      }),
    )
  }

  if (parts.length === 3 && parts[0] === 'cycles' && parts[1] === 'by-batch') {
    return fromDoc(
      await ctx.runQuery(internal.cycles_ops.byBatch, { ...actor, batchId: seg(parts, 2) }),
    )
  }

  if (parts.length === 3 && parts[0] === 'cycles' && parts[2] === 'schedule') {
    return fromDoc(await ctx.runQuery(internal.cycles_ops.schedule, { ...actor, id: seg(parts, 1) }))
  }

  if (parts.length === 4 && parts[0] === 'cycles' && parts[2] === 'report' && parts[3] === 'pl') {
    return fromOutcome(await ctx.runQuery(internal.reports_ops.cyclePl, { ...actor, id: seg(parts, 1) }))
  }

  if (
    parts.length === 4 &&
    parts[0] === 'cycles' &&
    parts[2] === 'report' &&
    parts[3] === 'performance'
  ) {
    return fromOutcome(
      await ctx.runQuery(internal.reports_ops.cyclePerformance, { ...actor, id: seg(parts, 1) }),
    )
  }

  return null
}

export async function handleSpecialPost(
  ctx: ActionCtx,
  sub: string,
  body: Record<string, unknown>,
  request: Request,
  auth: RouteAuth,
  correlation: string,
): Promise<HandlerResult | null> {
  const parts = segments(sub)
  if (parts === null) {
    return null
  }
  const actor = { userId: auth.userId, role: auth.role }
  const key = idempotencyKey(request)

  if (parts.length === 1 && parts[0] === 'cycles') {
    return fromOutcome(
      await ctx.runMutation(internal.cycles_ops.create, {
        ...actor,
        body,
        idempotencyKey: key,
        correlationId: correlation,
      }),
    )
  }

  if (parts.length === 3 && parts[0] === 'cycles' && parts[2] === 'move') {
    const greenhouseId = body['greenhouse_id']
    if (typeof greenhouseId !== 'string' || greenhouseId.length < 1 || greenhouseId.length > 120) {
      return invalid()
    }
    const reasonRaw = body['reason']
    if (reasonRaw !== undefined && (typeof reasonRaw !== 'string' || reasonRaw.length > 1000)) {
      return invalid()
    }
    const rev = requireRev(request)
    if (!rev.ok) {
      return { error: rev.error }
    }
    return fromDoc(
      await ctx.runMutation(internal.cycles_ops.move, {
        ...actor,
        id: seg(parts, 1),
        greenhouseId,
        reason: typeof reasonRaw === 'string' ? reasonRaw : null,
        expectedRev: rev.rev,
        correlationId: correlation,
      }),
    )
  }

  if (parts.length === 3 && parts[0] === 'cycles' && parts[2] === 'phase') {
    const toPhase = body['to_phase']
    if (typeof toPhase !== 'string') {
      return invalid()
    }
    if (typeof body['is_manual_override'] !== 'boolean') {
      return invalid()
    }
    const effectiveAtRaw = body['effective_at']
    if (effectiveAtRaw !== undefined && typeof effectiveAtRaw !== 'string') {
      return invalid()
    }
    const reasonRaw = body['reason']
    if (reasonRaw !== undefined && (typeof reasonRaw !== 'string' || reasonRaw.length > 1000)) {
      return invalid()
    }
    return fromDoc(
      await ctx.runMutation(internal.cycles_ops.phase, {
        ...actor,
        id: seg(parts, 1),
        toPhase,
        effectiveAt: typeof effectiveAtRaw === 'string' ? effectiveAtRaw : null,
        isManualOverride: body['is_manual_override'],
        reason: typeof reasonRaw === 'string' ? reasonRaw : null,
        correlationId: correlation,
      }),
    )
  }

  if (parts.length === 3 && parts[0] === 'cycles' && parts[2] === 'close') {
    const closeRaw = body['close_note']
    if (closeRaw !== undefined && (typeof closeRaw !== 'string' || closeRaw.length > 2000)) {
      return invalid()
    }
    const flushRaw = body['flush3_decision']
    if (flushRaw !== undefined && flushRaw !== 'continue' && flushRaw !== 'stop') {
      return invalid()
    }
    return fromDoc(
      await ctx.runMutation(internal.cycles_ops.close, {
        ...actor,
        id: seg(parts, 1),
        closeNote: typeof closeRaw === 'string' ? closeRaw : null,
        correlationId: correlation,
      }),
    )
  }

  if (parts.length === 3 && parts[0] === 'cycles' && parts[2] === 'amend') {
    const reason = body['reason']
    if (typeof reason !== 'string' || reason.length < 1 || reason.length > 1000) {
      return invalid()
    }
    const rawChanges = body['changes']
    if (!Array.isArray(rawChanges) || rawChanges.length < 1 || rawChanges.length > 20) {
      return invalid()
    }
    const changes: Array<{ field: string; value: unknown }> = []
    for (const item of rawChanges) {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) {
        return invalid()
      }
      const record = item as Record<string, unknown>
      const field = record['field']
      if (typeof field !== 'string' || field.length < 1) {
        return invalid()
      }
      changes.push({ field, value: record['value'] })
    }
    return fromDoc(
      await ctx.runMutation(internal.cycles_ops.amend, {
        ...actor,
        id: seg(parts, 1),
        reason,
        changes,
        correlationId: correlation,
      }),
    )
  }

  if (parts.length === 2 && parts[0] === 'production' && parts[1] === 'bulk') {
    return fromOutcome(
      await ctx.runMutation(internal.production_ops.bulkCreate, {
        ...actor,
        body,
        idempotencyKey: key,
        correlationId: correlation,
      }),
    )
  }

  if (parts.length === 2 && parts[0] === 'inventory' && parts[1] === 'issue') {
    return fromOutcome(
      await ctx.runMutation(internal.inventory_ops.issue, {
        ...actor,
        body,
        idempotencyKey: key,
        correlationId: correlation,
      }),
    )
  }

  if (parts.length === 2 && parts[0] === 'inventory' && parts[1] === 'receive') {
    return fromOutcome(
      await ctx.runMutation(internal.inventory_ops.receive, {
        ...actor,
        body,
        idempotencyKey: key,
        correlationId: correlation,
      }),
    )
  }

  if (parts.length === 2 && parts[0] === 'inventory' && parts[1] === 'adjust') {
    return fromOutcome(
      await ctx.runMutation(internal.inventory_ops.adjust, {
        ...actor,
        body,
        idempotencyKey: key,
        correlationId: correlation,
      }),
    )
  }

  if (parts.length === 2 && parts[0] === 'inventory' && parts[1] === 'waste') {
    return fromOutcome(
      await ctx.runMutation(internal.inventory_ops.waste, {
        ...actor,
        body,
        idempotencyKey: key,
        correlationId: correlation,
      }),
    )
  }

  if (parts.length === 1 && parts[0] === 'invoices') {
    return fromOutcome(
      await ctx.runMutation(internal.sales_ops.createInvoice, {
        ...actor,
        body,
        idempotencyKey: key,
        correlationId: correlation,
      }),
    )
  }

  if (parts.length === 3 && parts[0] === 'invoices' && parts[2] === 'payments') {
    return fromOutcome(
      await ctx.runMutation(internal.sales_ops.createPayment, {
        ...actor,
        invoiceId: seg(parts, 1),
        body,
        idempotencyKey: key,
        correlationId: correlation,
      }),
    )
  }

  if (parts.length === 3 && parts[0] === 'transactions' && parts[2] === 'return') {
    return fromOutcome(
      await ctx.runMutation(internal.sales_ops.createReturn, {
        ...actor,
        sourceId: seg(parts, 1),
        body,
        idempotencyKey: key,
        correlationId: correlation,
      }),
    )
  }

  if (parts.length === 3 && parts[0] === 'expenses' && parts[2] === 'approve') {
    return fromOutcome(
      await ctx.runMutation(internal.finance_ops.approveExpense, {
        ...actor,
        id: seg(parts, 1),
        body,
        correlationId: correlation,
      }),
    )
  }

  if (parts.length === 1 && parts[0] === 'users') {
    return fromOutcome(
      await ctx.runAction(internal.admin_node.createUser, {
        ...actor,
        body,
        correlationId: correlation,
      }),
    )
  }

  if (parts.length === 1 && parts[0] === 'devices') {
    return fromOutcome(
      await ctx.runMutation(internal.telemetry_ops.createDevice, {
        ...actor,
        body,
        correlationId: correlation,
      }),
    )
  }

  if (parts.length === 3 && parts[0] === 'devices' && parts[2] === 'rotate-key') {
    return fromOutcome(
      await ctx.runMutation(internal.telemetry_ops.rotateDeviceKey, {
        ...actor,
        id: seg(parts, 1),
        correlationId: correlation,
      }),
    )
  }

  if (parts.length === 2 && parts[0] === 'telemetry' && parts[1] === 'manual') {
    return fromOutcome(
      await ctx.runMutation(internal.telemetry_ops.manualReading, {
        ...actor,
        body,
        idempotencyKey: key,
        correlationId: correlation,
      }),
    )
  }

  if (parts.length === 2 && parts[0] === 'ai' && parts[1] === 'diagnose') {
    if (!hasPermission(auth.role, 'ai.diagnose')) {
      return { error: { code: 'FORBIDDEN', details: { permission: 'ai.diagnose' } } }
    }
    return { error: { code: 'AI_NOT_CONFIGURED' } }
  }

  return null
}

export async function handleSpecialPatch(
  ctx: ActionCtx,
  sub: string,
  body: unknown,
  request: Request,
  auth: RouteAuth,
  correlation: string,
): Promise<HandlerResult | null> {
  const parts = segments(sub)
  if (parts === null) {
    return null
  }
  const actor = { userId: auth.userId, role: auth.role }

  if (parts.length === 2 && parts[0] === 'users') {
    const rev = requireRev(request)
    if (!rev.ok) {
      return { error: rev.error }
    }
    return fromOutcome(
      await ctx.runMutation(internal.admin_ops.patchUser, {
        ...actor,
        id: seg(parts, 1),
        body,
        expectedRev: rev.rev,
        correlationId: correlation,
      }),
    )
  }

  if (parts.length === 2 && parts[0] === 'settings') {
    if (!(SETTING_KEYS as readonly string[]).includes(seg(parts, 1))) {
      return { error: { code: 'NOT_FOUND' } }
    }
    const rev = requireRev(request)
    if (!rev.ok) {
      return { error: rev.error }
    }
    return fromOutcome(
      await ctx.runMutation(internal.admin_ops.patchSettings, {
        ...actor,
        key: seg(parts, 1),
        body,
        expectedRev: rev.rev,
        correlationId: correlation,
      }),
    )
  }

  if (parts.length === 2 && parts[0] === 'devices') {
    const rev = requireRev(request)
    if (!rev.ok) {
      return { error: rev.error }
    }
    return fromOutcome(
      await ctx.runMutation(internal.telemetry_ops.patchDevice, {
        ...actor,
        id: seg(parts, 1),
        body,
        expectedRev: rev.rev,
        correlationId: correlation,
      }),
    )
  }

  if (parts.length === 2 && parts[0] === 'invoices') {
    const rev = requireRev(request)
    if (!rev.ok) {
      return { error: rev.error }
    }
    return fromOutcome(
      await ctx.runMutation(internal.sales_ops.patchInvoice, {
        ...actor,
        id: seg(parts, 1),
        body,
        expectedRev: rev.rev,
        correlationId: correlation,
      }),
    )
  }

  if (parts.length === 2 && parts[0] === 'cycles') {
    const rev = requireRev(request)
    if (!rev.ok) {
      return { error: rev.error }
    }
    return fromDoc(
      await ctx.runMutation(internal.cycles_ops.patch, {
        ...actor,
        id: seg(parts, 1),
        body,
        expectedRev: rev.rev,
        correlationId: correlation,
      }),
    )
  }

  return null
}

export async function handleSpecialDelete(
  ctx: ActionCtx,
  sub: string,
  request: Request,
  auth: RouteAuth,
  correlation: string,
): Promise<HandlerResult | null> {
  const parts = segments(sub)
  if (parts === null) {
    return null
  }
  const actor = { userId: auth.userId, role: auth.role }

  if (parts.length === 2 && parts[0] === 'users') {
    const rev = requireRev(request)
    if (!rev.ok) {
      return { error: rev.error }
    }
    return fromOutcome(
      await ctx.runMutation(internal.admin_ops.deleteUser, {
        ...actor,
        id: seg(parts, 1),
        expectedRev: rev.rev,
        correlationId: correlation,
      }),
    )
  }

  if (parts.length === 2 && parts[0] === 'devices') {
    const rev = requireRev(request)
    if (!rev.ok) {
      return { error: rev.error }
    }
    return fromOutcome(
      await ctx.runMutation(internal.telemetry_ops.deleteDevice, {
        ...actor,
        id: seg(parts, 1),
        expectedRev: rev.rev,
        correlationId: correlation,
      }),
    )
  }

  if (parts.length === 2 && parts[0] === 'invoices') {
    const rev = requireRev(request)
    if (!rev.ok) {
      return { error: rev.error }
    }
    return fromOutcome(
      await ctx.runMutation(internal.sales_ops.deleteInvoice, {
        ...actor,
        id: seg(parts, 1),
        expectedRev: rev.rev,
        correlationId: correlation,
      }),
    )
  }

  return null
}
