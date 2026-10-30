import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { z } from 'zod'
import { voidedInvoiceIds } from '../lib/aggregate'
import { writeAudit, diffChanges } from '../lib/audit'
import { type AuthContext } from '../lib/auth'
import type { ServerContext } from '../lib/context'
import { divRound } from '../lib/div-round'
import { ApiError, sendData } from '../lib/errors'
import { assertCycleOpen, parseIfMatch, permissionMiddleware } from '../lib/guards'
import { asyncRoute } from '../lib/http'
import { withIdempotency } from '../lib/idempotency'
import { derivedValueExceedsMoneyCap } from '../lib/resources'
import { isIsoUtc } from '../lib/validate'
import type { ListResult } from '../lib/repo/repo'
import { GRADES, type Grade } from '../../src/lib/data/schema/conventions'
import type { CustomerDoc, TransactionDoc } from '../../src/lib/data/schema'

const iso = z.string().refine(isIsoUtc)
const farmDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

const lineSchema = z.object({
  cycle_id: z.string().min(1),
  grade: z.enum(GRADES as [Grade, ...Grade[]]),
  qty_milli: z.number().int().positive(),
  unit_price_piastres: z.number().int().nonnegative().optional(),
})

const invoiceSchema = z.object({
  customer_id: z.string().min(1),
  lines: z.array(lineSchema).min(1).max(50),
  issued_at: iso,
  due_date: farmDate.optional(),
  payment_terms_days: z.number().int().min(0).max(365).optional(),
  dispatch_note_no: z.string().max(120).optional(),
  notes: z.string().max(2000).optional(),
})

const paymentSchema = z.object({
  amount_piastres: z.number().int().positive(),
  method: z.enum(['cash', 'bank', 'cheque', 'wallet']),
  occurred_at: iso,
  reference: z.string().max(120).optional(),
})

const returnSchema = z.object({
  qty_milli: z.number().int().positive(),
  return_reason: z.string().min(1).max(500),
  waste_category: z.string().min(1).max(60).optional(),
})

interface InvoiceTotals {
  total: number
  paid: number
  outstanding: number
}

async function allTransactions(
  ctx: ServerContext,
  filters: Array<{ field: string; op: '==' | 'in'; value: unknown }>,
): Promise<Array<TransactionDoc & { id: string }>> {
  const out: Array<TransactionDoc & { id: string }> = []
  let cursor: string | null = null
  for (;;) {
    const page: ListResult<TransactionDoc & { id: string }> = await ctx.repo.list<
      TransactionDoc & { id: string }
    >('transactions', {
      limit: 200,
      cursor,
      sortField: 'created_at',
      direction: 'asc',
      filters,
      includeDeleted: false,
    })
    out.push(...page.data)
    cursor = page.next_cursor
    if (cursor === null) {
      return out
    }
  }
}

export function signedQty(line: Pick<TransactionDoc, 'qty_milli' | 'is_return'>): number {
  return line.is_return ? -line.qty_milli : line.qty_milli
}

export async function invoiceTotals(
  ctx: ServerContext,
  invoiceId: string,
): Promise<InvoiceTotals> {
  const lines = await allTransactions(ctx, [{ field: 'invoice_id', op: '==', value: invoiceId }])
  const total = lines.reduce(
    (sum, line) => sum + divRound(signedQty(line) * line.unit_price_piastres, 1000),
    0,
  )
  const payments = await allPayments(ctx, invoiceId)
  const paid = payments.reduce((sum, payment) => sum + payment.amount_piastres, 0)
  return { total, paid, outstanding: total - paid }
}

interface PaymentDoc {
  amount_piastres: number
  direction: string
  invoice_id: string | null
  party_id?: string | null
  party_type?: string | null
}

/**
 * What the customer still owes: invoiced lines that are not void, less cash received.
 * Comparing lifetime sales to the ceiling blocks a customer who has already paid (P2-3).
 */
async function customerOutstanding(ctx: ServerContext, customerId: string): Promise<number> {
  const lines = await allTransactions(ctx, [{ field: 'customer_id', op: '==', value: customerId }])
  const voided = await voidedInvoiceIds(ctx)
  let sales = 0
  for (const line of lines) {
    if (line.invoice_id !== null && voided.has(line.invoice_id)) {
      continue
    }
    sales += divRound(signedQty(line) * line.unit_price_piastres, 1000)
  }
  let paid = 0
  let cursor: string | null = null
  for (;;) {
    const page: ListResult<PaymentDoc & { id: string }> = await ctx.repo.list<
      PaymentDoc & { id: string }
    >('payments', {
      limit: 200,
      cursor,
      sortField: 'occurred_at',
      direction: 'asc',
      filters: [
        { field: 'party_type', op: '==', value: 'customer' },
        { field: 'party_id', op: '==', value: customerId },
        { field: 'direction', op: '==', value: 'in' },
      ],
      includeDeleted: false,
    })
    paid += page.data.reduce((sum, payment) => sum + payment.amount_piastres, 0)
    cursor = page.next_cursor
    if (cursor === null) {
      return sales - paid
    }
  }
}

async function allPayments(ctx: ServerContext, invoiceId: string): Promise<PaymentDoc[]> {
  const out: PaymentDoc[] = []
  let cursor: string | null = null
  for (;;) {
    const page: ListResult<PaymentDoc & { id: string }> = await ctx.repo.list<
      PaymentDoc & { id: string }
    >('payments', {
      limit: 200,
      cursor,
      sortField: 'occurred_at',
      direction: 'asc',
      filters: [
        { field: 'invoice_id', op: '==', value: invoiceId },
        { field: 'direction', op: '==', value: 'in' },
      ],
      includeDeleted: false,
    })
    out.push(...page.data)
    cursor = page.next_cursor
    if (cursor === null) {
      return out
    }
  }
}

export function salesRoute(ctx: ServerContext): Router {
  const router = Router()

  router.post(
    '/invoices',
    permissionMiddleware(ctx, 'sales.create'),
    asyncRoute(async (req, res) => {
      const parsed = invoiceSchema.safeParse(req.body)
      if (!parsed.success) {
        throw ApiError.make('VALIDATION_FAILED', {
          field: parsed.error.issues[0]?.path.join('.'),
        })
      }
      const input = parsed.data
      const auth = req.auth as AuthContext
      const customerDoc = await ctx.repo.get('customers', input.customer_id)
      if (customerDoc === null) {
        throw ApiError.make('NOT_FOUND', { field: 'customer_id' })
      }
      const customer = customerDoc as unknown as CustomerDoc

      const resolvedLines: Array<{
        cycle_id: string
        grade: Grade
        qty_milli: number
        unit_price_piastres: number
      }> = []
      for (const line of input.lines) {
        let price = line.unit_price_piastres
        if (price === undefined) {
          const pricePage = await ctx.repo.list('price_list_items', {
            limit: 1,
            cursor: null,
            sortField: 'valid_from',
            direction: 'desc',
            filters: [
              { field: 'customer_id', op: '==', value: input.customer_id },
              { field: 'grade', op: '==', value: line.grade },
              { field: 'is_active', op: '==', value: true },
            ],
            includeDeleted: false,
          })
          const priceDoc = pricePage.data[0] as Record<string, unknown> | undefined
          price = priceDoc?.['price_piastres'] as number | undefined
        }
        if (price === undefined) {
          throw ApiError.make('PRICE_REQUIRED', { field: 'grade', grade: line.grade })
        }
        // §8.3 bounds the line's piastre value, not only its factors. The price arrives either from
        // the client or from the price list, and the product below faults past 2^53 either way.
        if (derivedValueExceedsMoneyCap(line.qty_milli, price)) {
          throw ApiError.make('VALIDATION_FAILED', { field: 'qty_milli' })
        }
        resolvedLines.push({ ...line, unit_price_piastres: price })
      }

      const total = resolvedLines.reduce(
        (sum, line) => sum + divRound(line.qty_milli * line.unit_price_piastres, 1000),
        0,
      )
      if (customer.credit_limit_piastres > 0) {
        const outstanding = await customerOutstanding(ctx, input.customer_id)
        if (outstanding + total > customer.credit_limit_piastres) {
          throw ApiError.make('CREDIT_LIMIT_EXCEEDED', {
            credit_limit_piastres: customer.credit_limit_piastres,
            outstanding_piastres: outstanding,
          })
        }
      }

      const result = await withIdempotency(ctx, req, req.body, async () => {
        const created = await ctx.repo.transaction(async (tx) => {
          const year = input.issued_at.slice(0, 4)
          const meta = await tx.get('meta', 'counters')
          const counters =
            meta === null ? {} : ((meta['counters'] as Record<string, number> | undefined) ?? {})
          const key = `invoice_seq_${year}`
          const seq = (counters[key] ?? 0) + 1
          const nextCounters = { ...counters, [key]: seq }
          if (meta === null) {
            await tx.create('meta', {
              id: 'counters',
              data: { counters: nextCounters },
              actor: 'system',
            })
          } else {
            await tx.update(
              'meta',
              'counters',
              { counters: nextCounters },
              meta['rev'] as number,
              'system',
            )
          }
          const countMeta = await tx.get('meta', 'counters')
          const invoiceId = await allocateInvoiceId(tx, countMeta?.['rev'] as number | undefined)
          const invoiceNo = `INV-${year}-${String(seq).padStart(4, '0')}`
          const now = ctx.now().toISOString()
          const invoiceData: Record<string, unknown> = {
            invoice_no: invoiceNo,
            customer_id: input.customer_id,
            issued_at: input.issued_at,
            due_date:
              input.due_date ??
              addDays(input.issued_at.slice(0, 10), input.payment_terms_days ?? customer.payment_terms_days),
            payment_terms_days: input.payment_terms_days ?? customer.payment_terms_days,
            status: 'issued',
            dispatch_note_no: input.dispatch_note_no ?? null,
            notes: input.notes ?? null,
          }
          const invoice = await tx.create('invoices', {
            id: invoiceId,
            data: invoiceData,
            actor: auth.user.id,
          })
          await writeAudit(tx, {
            at: now,
            actor: auth.user.id,
            action: 'create',
            collection: 'invoices',
            docId: invoiceId,
            changes: diffChanges(null, invoiceData),
            correlationId: req.correlationId,
            sessionId: auth.session.id,
          })
          const lines: Array<Record<string, unknown>> = []
          for (const line of resolvedLines) {
            await assertCycleOpen(tx, line.cycle_id)
            const lineId = `${invoiceId}-${lines.length + 1}`
            const data: Record<string, unknown> = {
              invoice_id: invoiceId,
              customer_id: input.customer_id,
              cycle_id: line.cycle_id,
              grade: line.grade,
              qty_milli: line.qty_milli,
              unit_price_piastres: line.unit_price_piastres,
              is_return: false,
              return_reason: null,
              waste_category: null,
              line_no: lines.length + 1,
            }
            const doc = await tx.create('transactions', { id: lineId, data, actor: auth.user.id })
            lines.push({
              ...doc,
              id: lineId,
              line_total_piastres: divRound(line.qty_milli * line.unit_price_piastres, 1000),
            })
          }
          return {
            ...invoice,
            id: invoiceId,
            total_piastres: total,
            paid_piastres: 0,
            outstanding_piastres: total,
            lines,
          }
        })
        return { status: 201, body: { data: created } }
      })
      if (result.replayed) {
        res.setHeader('Idempotent-Replay', 'true')
      }
      res.status(result.replayed ? 200 : result.status).json(result.body)
    }),
  )

  router.patch(
    '/invoices/:id',
    permissionMiddleware(ctx, 'sales.create'),
    asyncRoute(async (req, res) => {
      const id = req.params['id'] as string
      const rev = parseIfMatch(req)
      const auth = req.auth as AuthContext
      const allowed = new Set([
        'issued_at',
        'due_date',
        'payment_terms_days',
        'dispatch_note_no',
        'notes',
      ])
      if (typeof req.body !== 'object' || req.body === null) {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const patch: Record<string, unknown> = {}
      for (const [key, value] of Object.entries(req.body as Record<string, unknown>)) {
        if (!allowed.has(key)) {
          throw ApiError.make('FIELD_DERIVED', { field: key })
        }
        patch[key] = value
      }
      const updated = await ctx.repo.transaction(async (tx) => {
        const current = await tx.get('invoices', id)
        if (current === null) {
          throw ApiError.make('NOT_FOUND')
        }
        if (current['status'] !== 'draft') {
          throw ApiError.make('VALIDATION_FAILED', { reason: 'only drafts are editable' })
        }
        const next = await tx.update('invoices', id, patch, rev, auth.user.id)
        await writeAudit(tx, {
          at: ctx.now().toISOString(),
          actor: auth.user.id,
          action: 'update',
          collection: 'invoices',
          docId: id,
          changes: diffChanges(current, next, Object.keys(patch)),
          correlationId: req.correlationId,
          sessionId: auth.session.id,
        })
        return { ...next, id }
      })
      sendData(res, updated)
    }),
  )

  router.delete(
    '/invoices/:id',
    permissionMiddleware(ctx, 'sales.create'),
    asyncRoute(async (req, res) => {
      const id = req.params['id'] as string
      const rev = parseIfMatch(req)
      const auth = req.auth as AuthContext
      await ctx.repo.transaction(async (tx) => {
        const current = await tx.get('invoices', id)
        if (current === null) {
          throw ApiError.make('NOT_FOUND')
        }
        if (current['status'] === 'draft') {
          await tx.softDelete('invoices', id, rev, auth.user.id)
          await writeAudit(tx, {
            at: ctx.now().toISOString(),
            actor: auth.user.id,
            action: 'delete',
            collection: 'invoices',
            docId: id,
            correlationId: req.correlationId,
            sessionId: auth.session.id,
          })
          return
        }
        if (current['status'] === 'void') {
          throw ApiError.make('VALIDATION_FAILED', { reason: 'already void' })
        }
        const next = await tx.update('invoices', id, { status: 'void' }, rev, auth.user.id)
        await writeAudit(tx, {
          at: ctx.now().toISOString(),
          actor: auth.user.id,
          action: 'void_invoice',
          collection: 'invoices',
          docId: id,
          changes: { status: { from: current['status'], to: next['status'] } },
          correlationId: req.correlationId,
          sessionId: auth.session.id,
        })
      })
      res.status(204).end()
    }),
  )

  router.post(
    '/invoices/:id/payments',
    permissionMiddleware(ctx, 'payments.create'),
    asyncRoute(async (req, res) => {
      const parsed = paymentSchema.safeParse(req.body)
      if (!parsed.success) {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const id = req.params['id'] as string
      const auth = req.auth as AuthContext
      const result = await withIdempotency(ctx, req, req.body, async () => {
        const created = await ctx.repo.transaction(async (tx) => {
          // The invoice and its totals are read inside the transaction so two concurrent
          // payments contend on the invoice revision instead of both passing the check.
          const invoiceNow = await tx.get('invoices', id)
          if (invoiceNow === null) {
            throw ApiError.make('NOT_FOUND')
          }
          if (invoiceNow['status'] === 'void') {
            throw ApiError.make('INVOICE_VOID')
          }
          const totals = await invoiceTotals(ctx, id)
          if (parsed.data.amount_piastres > totals.outstanding) {
            throw ApiError.make('OVERPAYMENT', {
              outstanding_piastres: totals.outstanding,
            })
          }
          const now = ctx.now().toISOString()
          const paymentData: Record<string, unknown> = {
            direction: 'in',
            party_type: 'customer',
            party_id: invoiceNow['customer_id'],
            invoice_id: id,
            expense_id: null,
            amount_piastres: parsed.data.amount_piastres,
            method: parsed.data.method,
            petty_cash_id: null,
            occurred_at: parsed.data.occurred_at,
            reference: parsed.data.reference ?? null,
          }
          const paymentId = `pay-${id}-${randomUUID()}`
          const payment = await tx.create('payments', {
            id: paymentId,
            data: paymentData,
            actor: auth.user.id,
          })
          const newPaid = totals.paid + parsed.data.amount_piastres
          const status = newPaid >= totals.total ? 'paid' : 'partially_paid'
          const next = await tx.update(
            'invoices',
            id,
            { status },
            invoiceNow['rev'] as number,
            auth.user.id,
          )
          await writeAudit(tx, {
            at: now,
            actor: auth.user.id,
            action: 'create',
            collection: 'payments',
            docId: paymentId,
            changes: diffChanges(null, paymentData),
            correlationId: req.correlationId,
            sessionId: auth.session.id,
          })
          return {
            ...payment,
            id: paymentId,
            invoice: {
              ...next,
              id,
              total_piastres: totals.total,
              paid_piastres: newPaid,
              outstanding_piastres: totals.total - newPaid,
            },
          }
        })
        return { status: 201, body: { data: created } }
      })
      if (result.replayed) {
        res.setHeader('Idempotent-Replay', 'true')
      }
      res.status(result.replayed ? 200 : result.status).json(result.body)
    }),
  )

  router.post(
    '/transactions/:id/return',
    permissionMiddleware(ctx, 'sales.return'),
    asyncRoute(async (req, res) => {
      const parsed = returnSchema.safeParse(req.body)
      if (!parsed.success) {
        throw ApiError.make('VALIDATION_FAILED')
      }
      const id = req.params['id'] as string
      const auth = req.auth as AuthContext
      const result = await withIdempotency(ctx, req, req.body, async () => {
        const created = await ctx.repo.transaction(async (tx) => {
          const sourceNow = await tx.get('transactions', id)
          if (sourceNow === null) {
            throw ApiError.make('NOT_FOUND')
          }
          if (sourceNow['is_return'] === true) {
            throw ApiError.make('RETURN_EXCEEDS_SOLD', { reason: 'cannot return a return' })
          }
          const soldQty = sourceNow['qty_milli'] as number
          const invoiceNow = await tx.get('invoices', String(sourceNow['invoice_id']))
          if (invoiceNow === null) {
            throw ApiError.make('NOT_FOUND', { field: 'invoice_id' })
          }
          if (invoiceNow['status'] === 'void') {
            throw ApiError.make('INVOICE_VOID')
          }
          // PRD §12: returns against one line are cumulative — two returns of the full
          // quantity must not both pass.
          const priorLines = await allTransactions(ctx, [
            { field: 'invoice_id', op: '==', value: sourceNow['invoice_id'] },
          ])
          const alreadyReturned = priorLines
            .filter(
              (line) =>
                line.is_return &&
                (line as TransactionDoc & { line_no?: unknown }).line_no === `${id}:return`,
            )
            .reduce((sum, line) => sum + line.qty_milli, 0)
          if (alreadyReturned + parsed.data.qty_milli > soldQty) {
            throw ApiError.make('RETURN_EXCEEDS_SOLD', {
              sold_qty_milli: soldQty,
              returned_qty_milli: alreadyReturned,
            })
          }
          const lineId = `${id}-r${randomUUID()}`
          const data: Record<string, unknown> = {
            invoice_id: sourceNow['invoice_id'],
            customer_id: sourceNow['customer_id'],
            cycle_id: sourceNow['cycle_id'],
            grade: sourceNow['grade'],
            qty_milli: parsed.data.qty_milli,
            unit_price_piastres: sourceNow['unit_price_piastres'],
            is_return: true,
            return_reason: parsed.data.return_reason,
            waste_category: parsed.data.waste_category ?? null,
            line_no: `${id}:return`,
          }
          const doc = await tx.create('transactions', { id: lineId, data, actor: auth.user.id })
          // Touch the sold line so a concurrent return collides on its revision instead of
          // writing a second refund against stale totals.
          await tx.update('transactions', id, {}, sourceNow['rev'] as number, auth.user.id)
          await writeAudit(tx, {
            at: ctx.now().toISOString(),
            actor: auth.user.id,
            action: 'create',
            collection: 'transactions',
            docId: lineId,
            changes: diffChanges(null, data),
            correlationId: req.correlationId,
            sessionId: auth.session.id,
          })
          return {
            ...doc,
            id: lineId,
            line_total_piastres: divRound(
              -parsed.data.qty_milli * (sourceNow['unit_price_piastres'] as number),
              1000,
            ),
          }
        })
        return { status: 201, body: { data: created } }
      })
      if (result.replayed) {
        res.setHeader('Idempotent-Replay', 'true')
      }
      res.status(result.replayed ? 200 : result.status).json(result.body)
    }),
  )

  return router
}

async function allocateInvoiceId(tx: {
  get: (c: string, id: string) => Promise<Record<string, unknown> | null>
  update: (
    c: string,
    id: string,
    patch: Record<string, unknown>,
    rev: number,
    actor: string,
  ) => Promise<Record<string, unknown>>
  create: (
    c: string,
    input: { id?: string; data: Record<string, unknown>; actor: string },
  ) => Promise<Record<string, unknown>>
}, _rev: number | undefined): Promise<string> {
  const meta = await tx.get('meta', 'counters')
  const counters =
    meta === null ? {} : ((meta['counters'] as Record<string, number> | undefined) ?? {})
  const next = (counters['invoices'] ?? 0) + 1
  const nextCounters = { ...counters, invoices: next }
  if (meta === null) {
    await tx.create('meta', { id: 'counters', data: { counters: nextCounters }, actor: 'system' })
  } else {
    await tx.update('meta', 'counters', { counters: nextCounters }, meta['rev'] as number, 'system')
  }
  return String(next)
}

function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00.000Z`)
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}
