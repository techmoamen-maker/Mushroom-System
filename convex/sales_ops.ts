import { v } from 'convex/values'
import { internalMutation } from './_generated/server'
import type { MutationCtx } from './_generated/server'
import { listAll, voidedInvoiceIds } from './lib/aggregate'
import { diffChanges, writeAudit } from './lib/audit'
import { completeDoc, findRowByAppId, genericDb, withoutSystemFields, type GenericDb } from './lib/db'
import { newId } from './lib/crypto'
import { ApiError } from './lib/errors'
import { requirePermission, type AuthUser } from './lib/guards'
import { withIdempotency } from './lib/idempotency'
import { divRound } from './lib/money'
import { derivedValueExceedsMoneyCap } from './lib/resources'
import { guard, resultValidator } from './lib/result'
import { storedFieldsFor } from './lib/crud'
import { isIsoUtc } from './lib/validate'
import type { UserRole } from './lib/constants'

const roleValidator = v.union(
  v.literal('owner'),
  v.literal('supervisor'),
  v.literal('harvesting_lead'),
  v.literal('storekeeper'),
  v.literal('accountant'),
)

const GRADES = ['A', 'B', 'C'] as const
type Grade = (typeof GRADES)[number]

const outcomeValidator = v.object({
  status: v.number(),
  body: v.any(),
  replayed: v.boolean(),
})

function authFrom(args: { userId: string; role: string }): AuthUser {
  return { id: args.userId, name: '', role: args.role as UserRole, permissions: [] }
}

function asObject(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null) {
    throw ApiError.make('VALIDATION_FAILED')
  }
  return body as Record<string, unknown>
}

function str(value: unknown, max = 120): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max) {
    throw ApiError.make('VALIDATION_FAILED')
  }
  return value
}

function optionalText(value: unknown, max: number): string | undefined {
  if (value === undefined) {
    return undefined
  }
  if (typeof value !== 'string' || value.length > max) {
    throw ApiError.make('VALIDATION_FAILED')
  }
  return value
}

function positiveInt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw ApiError.make('VALIDATION_FAILED')
  }
  return value
}

function nonNegativeInt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw ApiError.make('VALIDATION_FAILED')
  }
  return value
}

function isoOrThrow(value: unknown): string {
  if (typeof value !== 'string' || !isIsoUtc(value)) {
    throw ApiError.make('VALIDATION_FAILED')
  }
  return value
}

function isFarmDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
}

function signedValue(line: Record<string, unknown>): number {
  const qty = typeof line['qty_milli'] === 'number' ? line['qty_milli'] : 0
  const price = typeof line['unit_price_piastres'] === 'number' ? line['unit_price_piastres'] : 0
  const signedQty = line['is_return'] === true ? -qty : qty
  return divRound(signedQty * price, 1000)
}

async function findLive(
  db: GenericDb,
  collection: string,
  id: string,
): Promise<Record<string, unknown> | null> {
  const found = await db
    .query(collection)
    .withIndex('by_app_id', (q: any) => q.eq('id', id))
    .first()
  const doc = (found as Record<string, unknown> | null) ?? null
  if (doc === null) {
    return null
  }
  if (doc['deleted_at'] !== null && doc['deleted_at'] !== undefined) {
    return null
  }
  return doc
}

export interface InvoiceTotals {
  total: number
  paid: number
  outstanding: number
}

async function invoiceLines(
  db: GenericDb,
  invoiceId: string,
): Promise<Array<Record<string, unknown>>> {
  return await listAll(db, 'transactions', [
    { field: 'invoice_id', op: '==', value: invoiceId },
  ])
}

async function invoicePayments(
  db: GenericDb,
  invoiceId: string,
): Promise<Array<Record<string, unknown>>> {
  return await listAll(db, 'payments', [
    { field: 'invoice_id', op: '==', value: invoiceId },
    { field: 'direction', op: '==', value: 'in' },
  ])
}

async function invoiceTotals(db: GenericDb, invoiceId: string): Promise<InvoiceTotals> {
  const lines = await invoiceLines(db, invoiceId)
  const total = lines.reduce((sum, line) => sum + signedValue(line), 0)
  const payments = await invoicePayments(db, invoiceId)
  const paid = payments.reduce(
    (sum, payment) =>
      sum + (typeof payment['amount_piastres'] === 'number' ? payment['amount_piastres'] : 0),
    0,
  )
  return { total, paid, outstanding: total - paid }
}

async function customerOutstanding(db: GenericDb, customerId: string): Promise<number> {
  const lines = await listAll(db, 'transactions', [
    { field: 'customer_id', op: '==', value: customerId },
  ])
  const voided = await voidedInvoiceIds(db)
  let sales = 0
  for (const line of lines) {
    const invoiceId = line['invoice_id']
    if (typeof invoiceId === 'string' && voided.has(invoiceId)) {
      continue
    }
    sales += signedValue(line)
  }
  const payments = await listAll(db, 'payments', [
    { field: 'party_type', op: '==', value: 'customer' },
    { field: 'party_id', op: '==', value: customerId },
    { field: 'direction', op: '==', value: 'in' },
  ])
  const paid = payments.reduce(
    (sum, payment) =>
      sum + (typeof payment['amount_piastres'] === 'number' ? payment['amount_piastres'] : 0),
    0,
  )
  return sales - paid
}

function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00.000Z`)
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}

interface ResolvedLine {
  cycle_id: string
  grade: Grade
  qty_milli: number
  unit_price_piastres: number
}

async function readMetaCounters(ctx: MutationCtx): Promise<{
  rowId: unknown
  counters: Record<string, number>
  rev: number
}> {
  const db = genericDb(ctx)
  const row = await findRowByAppId(db, 'meta', 'counters')
  if (row === null) {
    return { rowId: null, counters: {}, rev: 0 }
  }
  return {
    rowId: row.docId,
    counters: (row.doc['counters'] as Record<string, number> | undefined) ?? {},
    rev: typeof row.doc['rev'] === 'number' ? row.doc['rev'] : 0,
  }
}

async function writeMetaCounters(
  ctx: MutationCtx,
  state: { rowId: unknown; counters: Record<string, number>; rev: number },
  nextCounters: Record<string, number>,
  nowIso: string,
): Promise<void> {
  const db = genericDb(ctx)
  if (state.rowId === null) {
    await db.insert('meta', {
      id: 'counters',
      counters: nextCounters,
      updated_at: nowIso,
      rev: 1,
    })
  } else {
    await db.patch('meta', state.rowId, {
      counters: nextCounters,
      updated_at: nowIso,
      rev: state.rev + 1,
    })
  }
}

function insertStored(
  collection: 'invoices' | 'transactions',
  id: string,
  data: Record<string, unknown>,
  actor: string,
  nowIso: string,
): Record<string, unknown> {
  return {
    ...completeDoc(collection, data),
    id,
    ...storedFieldsFor(collection, actor, nowIso),
  }
}

export const createInvoice = internalMutation({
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
      requirePermission(auth, 'sales.create')
      const body = asObject(args.body)
      const customerId = str(body['customer_id'])
      const rawLines = body['lines']
      if (!Array.isArray(rawLines) || rawLines.length < 1 || rawLines.length > 50) {
        throw ApiError.make('VALIDATION_FAILED', { field: 'lines' })
      }
      const requested = rawLines.map((raw) => {
        const line = asObject(raw)
        const grade = line['grade']
        if (typeof grade !== 'string' || !GRADES.includes(grade as Grade)) {
          throw ApiError.make('VALIDATION_FAILED', { field: 'grade' })
        }
        const price =
          line['unit_price_piastres'] === undefined
            ? undefined
            : nonNegativeInt(line['unit_price_piastres'])
        return {
          cycle_id: str(line['cycle_id']),
          grade: grade as Grade,
          qty_milli: positiveInt(line['qty_milli']),
          unit_price_piastres: price,
        }
      })
      const issuedAt = isoOrThrow(body['issued_at'])
      const dueDate = body['due_date']
      if (dueDate !== undefined && !isFarmDate(dueDate)) {
        throw ApiError.make('VALIDATION_FAILED', { field: 'due_date' })
      }
      const terms =
        body['payment_terms_days'] === undefined
          ? undefined
          : nonNegativeInt(body['payment_terms_days'])
      if (terms !== undefined && terms > 365) {
        throw ApiError.make('VALIDATION_FAILED', { field: 'payment_terms_days' })
      }
      const dispatchNote = optionalText(body['dispatch_note_no'], 120)
      const notes = optionalText(body['notes'], 2000)

      const db = genericDb(ctx)
      const customer = await findLive(db, 'customers', customerId)
      if (customer === null) {
        throw ApiError.make('NOT_FOUND', { field: 'customer_id' })
      }
      const customerTerms =
        typeof customer['payment_terms_days'] === 'number' ? customer['payment_terms_days'] : 0
      const creditLimit =
        typeof customer['credit_limit_piastres'] === 'number'
          ? customer['credit_limit_piastres']
          : 0

      const resolved: ResolvedLine[] = []
      for (const line of requested) {
        let price = line.unit_price_piastres
        if (price === undefined) {
          const candidates = await listAll(db, 'price_list_items', [
            { field: 'customer_id', op: '==', value: customerId },
            { field: 'grade', op: '==', value: line.grade },
            { field: 'is_active', op: '==', value: true },
          ])
          let latest: Record<string, unknown> | null = null
          for (const candidate of candidates) {
            if (
              latest === null ||
              String(candidate['valid_from'] ?? '') > String(latest['valid_from'] ?? '')
            ) {
              latest = candidate
            }
          }
          price =
            latest !== null && typeof latest['price_piastres'] === 'number'
              ? latest['price_piastres']
              : undefined
        }
        if (price === undefined) {
          throw ApiError.make('PRICE_REQUIRED', { field: 'grade', grade: line.grade })
        }
        if (derivedValueExceedsMoneyCap(line.qty_milli, price)) {
          throw ApiError.make('VALIDATION_FAILED', { field: 'qty_milli' })
        }
        resolved.push({ ...line, unit_price_piastres: price })
      }

      const total = resolved.reduce(
        (sum, line) => sum + divRound(line.qty_milli * line.unit_price_piastres, 1000),
        0,
      )
      if (creditLimit > 0) {
        const outstanding = await customerOutstanding(db, customerId)
        if (outstanding + total > creditLimit) {
          throw ApiError.make('CREDIT_LIMIT_EXCEEDED', {
            credit_limit_piastres: creditLimit,
            outstanding_piastres: outstanding,
          })
        }
      }

      return await withIdempotency(
        ctx,
        args.idempotencyKey,
        args.body,
        async () => {
          for (const line of resolved) {
            const cycle = await findLive(db, 'cycles', line.cycle_id)
            if (cycle === null) {
              throw ApiError.make('NOT_FOUND', { field: 'cycle_id' })
            }
            if (cycle['status'] === 'closed' || cycle['status'] === 'abandoned') {
              throw ApiError.make('CYCLE_CLOSED', { cycle_id: line.cycle_id })
            }
          }
          const nowIso = new Date().toISOString()
          const year = issuedAt.slice(0, 4)
          const meta = await readMetaCounters(ctx)
          const seq = (meta.counters[`invoice_seq_${year}`] ?? 0) + 1
          const invoiceNumber = (meta.counters['invoices'] ?? 0) + 1
          await writeMetaCounters(
            ctx,
            meta,
            { ...meta.counters, [`invoice_seq_${year}`]: seq, invoices: invoiceNumber },
            nowIso,
          )
          const invoiceId = String(invoiceNumber)
          const invoiceNo = `INV-${year}-${String(seq).padStart(4, '0')}`
          const invoiceData: Record<string, unknown> = {
            invoice_no: invoiceNo,
            customer_id: customerId,
            issued_at: issuedAt,
            due_date: dueDate ?? addDays(issuedAt.slice(0, 10), terms ?? customerTerms),
            payment_terms_days: terms ?? customerTerms,
            status: 'issued',
            dispatch_note_no: dispatchNote ?? null,
            notes: notes ?? null,
          }
          const invoiceDoc = insertStored('invoices', invoiceId, invoiceData, auth.id, nowIso)
          await db.insert('invoices', invoiceDoc)
          await writeAudit(ctx, {
            at: nowIso,
            actor: auth.id,
            action: 'create',
            collection: 'invoices',
            docId: invoiceId,
            changes: diffChanges(null, invoiceData),
            correlationId: args.correlationId,
          })
          const lines: Array<Record<string, unknown>> = []
          for (const line of resolved) {
            const n = lines.length + 1
            const lineId = `${invoiceId}-${n}`
            const lineData: Record<string, unknown> = {
              invoice_id: invoiceId,
              customer_id: customerId,
              cycle_id: line.cycle_id,
              grade: line.grade,
              qty_milli: line.qty_milli,
              unit_price_piastres: line.unit_price_piastres,
              is_return: false,
              return_reason: null,
              waste_category: null,
              line_no: n,
            }
            const lineDoc = insertStored('transactions', lineId, lineData, auth.id, nowIso)
            await db.insert('transactions', lineDoc)
            lines.push({
              ...lineDoc,
              line_total_piastres: divRound(line.qty_milli * line.unit_price_piastres, 1000),
            })
          }
          return {
            status: 201,
            body: {
              data: {
                ...invoiceDoc,
                total_piastres: total,
                paid_piastres: 0,
                outstanding_piastres: total,
                lines,
              },
            },
          }
        },
        args.correlationId,
        { userId: args.userId, endpoint: 'sales:createInvoice' },
      )
    })
  },
})

export const patchInvoice = internalMutation({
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
      const auth = authFrom(args)
      requirePermission(auth, 'sales.create')
      const allowed = new Set([
        'issued_at',
        'due_date',
        'payment_terms_days',
        'dispatch_note_no',
        'notes',
      ])
      const body = asObject(args.body)
      const patch: Record<string, unknown> = {}
      for (const [key, value] of Object.entries(body)) {
        if (!allowed.has(key)) {
          throw ApiError.make('FIELD_DERIVED', { field: key })
        }
        patch[key] = value
      }
      const db = genericDb(ctx)
      const row = await findRowByAppId(db, 'invoices', args.id)
      if (row === null) {
        throw ApiError.make('NOT_FOUND')
      }
      const current = row.doc
      if (current['status'] !== 'draft') {
        throw ApiError.make('VALIDATION_FAILED', { reason: 'only drafts are editable' })
      }
      if (current['rev'] !== args.expectedRev) {
        throw ApiError.make('CONFLICT_VERSION', {
          expected: current['rev'],
          provided: args.expectedRev,
        })
      }
      const nowIso = new Date().toISOString()
      const next = {
        ...patch,
        updated_at: nowIso,
        updated_by: auth.id,
        rev: args.expectedRev + 1,
      }
      await db.patch('invoices', row.docId, next)
      await writeAudit(ctx, {
        at: nowIso,
        actor: auth.id,
        action: 'update',
        collection: 'invoices',
        docId: args.id,
        changes: diffChanges(current, { ...current, ...patch }, Object.keys(patch)),
        correlationId: args.correlationId,
      })
      return {
        status: 200,
        body: { data: withoutSystemFields({ ...current, ...patch, ...next }) },
        replayed: false,
      }
    })
  },
})

export const deleteInvoice = internalMutation({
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
      const auth = authFrom(args)
      requirePermission(auth, 'sales.create')
      const db = genericDb(ctx)
      const row = await findRowByAppId(db, 'invoices', args.id)
      if (row === null) {
        throw ApiError.make('NOT_FOUND')
      }
      const current = row.doc
      const nowIso = new Date().toISOString()
      if (current['status'] === 'draft') {
        if (current['rev'] !== args.expectedRev) {
          throw ApiError.make('CONFLICT_VERSION', {
            expected: current['rev'],
            provided: args.expectedRev,
          })
        }
        await db.patch('invoices', row.docId, {
          deleted_at: nowIso,
          updated_at: nowIso,
          updated_by: auth.id,
          rev: args.expectedRev + 1,
        })
        await writeAudit(ctx, {
          at: nowIso,
          actor: auth.id,
          action: 'delete',
          collection: 'invoices',
          docId: args.id,
          correlationId: args.correlationId,
        })
        return { status: 204, body: null, replayed: false }
      }
      if (current['status'] === 'void') {
        throw ApiError.make('VALIDATION_FAILED', { reason: 'already void' })
      }
      if (current['rev'] !== args.expectedRev) {
        throw ApiError.make('CONFLICT_VERSION', {
          expected: current['rev'],
          provided: args.expectedRev,
        })
      }
      await db.patch('invoices', row.docId, {
        status: 'void',
        updated_at: nowIso,
        updated_by: auth.id,
        rev: args.expectedRev + 1,
      })
      await writeAudit(ctx, {
        at: nowIso,
        actor: auth.id,
        action: 'void_invoice',
        collection: 'invoices',
        docId: args.id,
        changes: { status: { from: current['status'], to: 'void' } },
        correlationId: args.correlationId,
      })
      return { status: 204, body: null, replayed: false }
    })
  },
})

export const createPayment = internalMutation({
  args: {
    userId: v.string(),
    role: roleValidator,
    invoiceId: v.string(),
    body: v.any(),
    idempotencyKey: v.union(v.string(), v.null()),
    correlationId: v.string(),
  },
  returns: resultValidator(outcomeValidator),
  handler: async (ctx, args) => {
    return await guard(async () => {
      const auth = authFrom(args)
      requirePermission(auth, 'payments.create')
      const body = asObject(args.body)
      const amountPiastres = positiveInt(body['amount_piastres'])
      const method = body['method']
      if (method !== 'cash' && method !== 'bank' && method !== 'cheque' && method !== 'wallet') {
        throw ApiError.make('VALIDATION_FAILED', { field: 'method' })
      }
      const occurredAt = isoOrThrow(body['occurred_at'])
      const reference = optionalText(body['reference'], 120)
      const db = genericDb(ctx)
      return await withIdempotency(
        ctx,
        args.idempotencyKey,
        args.body,
        async () => {
          const invoiceRow = await findRowByAppId(db, 'invoices', args.invoiceId)
          if (invoiceRow === null) {
            throw ApiError.make('NOT_FOUND')
          }
          const invoice = invoiceRow.doc
          if (invoice['deleted_at'] !== null && invoice['deleted_at'] !== undefined) {
            throw ApiError.make('NOT_FOUND')
          }
          if (invoice['status'] === 'void') {
            throw ApiError.make('INVOICE_VOID')
          }
          const totals = await invoiceTotals(db, args.invoiceId)
          if (amountPiastres > totals.outstanding) {
            throw ApiError.make('OVERPAYMENT', { outstanding_piastres: totals.outstanding })
          }
          const nowIso = new Date().toISOString()
          const paymentData: Record<string, unknown> = {
            direction: 'in',
            party_type: 'customer',
            party_id: invoice['customer_id'],
            invoice_id: args.invoiceId,
            expense_id: null,
            amount_piastres: amountPiastres,
            method,
            petty_cash_id: null,
            occurred_at: occurredAt,
            reference: reference ?? null,
          }
          const paymentId = `pay-${args.invoiceId}-${newId()}`
          const paymentDoc = {
            ...completeDoc('payments', paymentData),
            id: paymentId,
            created_at: nowIso,
            created_by: auth.id,
          }
          await db.insert('payments', paymentDoc)
          const newPaid = totals.paid + amountPiastres
          const status = newPaid >= totals.total ? 'paid' : 'partially_paid'
          const invoiceRev = typeof invoice['rev'] === 'number' ? invoice['rev'] : 1
          await db.patch('invoices', invoiceRow.docId, {
            status,
            updated_at: nowIso,
            updated_by: auth.id,
            rev: invoiceRev + 1,
          })
          await writeAudit(ctx, {
            at: nowIso,
            actor: auth.id,
            action: 'create',
            collection: 'payments',
            docId: paymentId,
            changes: diffChanges(null, paymentData),
            correlationId: args.correlationId,
          })
          const nextInvoice = {
            ...invoice,
            status,
            updated_at: nowIso,
            updated_by: auth.id,
            rev: invoiceRev + 1,
          }
          return {
            status: 201,
            body: {
              data: {
                ...paymentDoc,
                invoice: {
                  ...withoutSystemFields(nextInvoice),
                  id: args.invoiceId,
                  total_piastres: totals.total,
                  paid_piastres: newPaid,
                  outstanding_piastres: totals.total - newPaid,
                },
              },
            },
          }
        },
        args.correlationId,
        { userId: args.userId, endpoint: 'sales:createPayment' },
      )
    })
  },
})

export const createReturn = internalMutation({
  args: {
    userId: v.string(),
    role: roleValidator,
    sourceId: v.string(),
    body: v.any(),
    idempotencyKey: v.union(v.string(), v.null()),
    correlationId: v.string(),
  },
  returns: resultValidator(outcomeValidator),
  handler: async (ctx, args) => {
    return await guard(async () => {
      const auth = authFrom(args)
      requirePermission(auth, 'sales.return')
      const body = asObject(args.body)
      const qtyMilli = positiveInt(body['qty_milli'])
      const returnReason = str(body['return_reason'], 500)
      const wasteCategory = optionalText(body['waste_category'], 60)
      const db = genericDb(ctx)
      return await withIdempotency(
        ctx,
        args.idempotencyKey,
        args.body,
        async () => {
          const source = await findLive(db, 'transactions', args.sourceId)
          if (source === null) {
            throw ApiError.make('NOT_FOUND')
          }
          if (source['is_return'] === true) {
            throw ApiError.make('RETURN_EXCEEDS_SOLD', { reason: 'cannot return a return' })
          }
          const soldQty = typeof source['qty_milli'] === 'number' ? source['qty_milli'] : 0
          const invoiceId = String(source['invoice_id'])
          const invoice = await findLive(db, 'invoices', invoiceId)
          if (invoice === null) {
            throw ApiError.make('NOT_FOUND', { field: 'invoice_id' })
          }
          if (invoice['status'] === 'void') {
            throw ApiError.make('INVOICE_VOID')
          }
          const priorLines = await invoiceLines(db, invoiceId)
          const alreadyReturned = priorLines
            .filter(
              (line) =>
                line['is_return'] === true && line['line_no'] === `${args.sourceId}:return`,
            )
            .reduce(
              (sum, line) => sum + (typeof line['qty_milli'] === 'number' ? line['qty_milli'] : 0),
              0,
            )
          if (alreadyReturned + qtyMilli > soldQty) {
            throw ApiError.make('RETURN_EXCEEDS_SOLD', {
              sold_qty_milli: soldQty,
              returned_qty_milli: alreadyReturned,
            })
          }
          const nowIso = new Date().toISOString()
          const lineId = `${args.sourceId}-r${newId()}`
          const price =
            typeof source['unit_price_piastres'] === 'number'
              ? source['unit_price_piastres']
              : 0
          const data: Record<string, unknown> = {
            invoice_id: source['invoice_id'],
            customer_id: source['customer_id'],
            cycle_id: source['cycle_id'],
            grade: source['grade'],
            qty_milli: qtyMilli,
            unit_price_piastres: price,
            is_return: true,
            return_reason: returnReason,
            waste_category: wasteCategory ?? null,
            line_no: `${args.sourceId}:return`,
          }
          const lineDoc = insertStored('transactions', lineId, data, auth.id, nowIso)
          await db.insert('transactions', lineDoc)
          const sourceRow = await findRowByAppId(db, 'transactions', args.sourceId)
          if (sourceRow !== null) {
            const sourceRev =
              typeof sourceRow.doc['rev'] === 'number' ? sourceRow.doc['rev'] : 1
            await db.patch('transactions', sourceRow.docId, {
              updated_at: nowIso,
              updated_by: auth.id,
              rev: sourceRev + 1,
            })
          }
          await writeAudit(ctx, {
            at: nowIso,
            actor: auth.id,
            action: 'create',
            collection: 'transactions',
            docId: lineId,
            changes: diffChanges(null, data),
            correlationId: args.correlationId,
          })
          return {
            status: 201,
            body: {
              data: {
                ...lineDoc,
                line_total_piastres: divRound(-qtyMilli * price, 1000),
              },
            },
          }
        },
        args.correlationId,
        { userId: args.userId, endpoint: 'sales:createReturn' },
      )
    })
  },
})
