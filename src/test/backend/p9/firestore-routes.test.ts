import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { Firestore } from 'firebase-admin/firestore'
import { FirestoreRepo } from '../../../../api/lib/repo/firestore'
import { FakeFirestore, indexesFromManifest } from '../fake-firestore'
import {
  FROZEN_NOW,
  addCycle4Costs,
  addRow,
  addWholesaleCustomer,
  data,
  errorCode,
  startFarmOn,
  type Farm,
} from '../p8/farm-harness'

/**
 * The routes, on the backend that is actually deployed.
 *
 * Every route test in this repo ran on `MemoryRepo`, so the whole green surface was a statement about
 * a double. `firestore-adapter.test.ts` pins the adapter in isolation; this file boots the same Express
 * app on `FirestoreRepo` over `FakeFirestore` with `firestore.indexes.json` loaded, which adds the one
 * rule no double can fake: a query whose filters and sort are not covered by a declared composite index
 * fails at read time on real Firestore, whatever the code around it looks like.
 *
 * So each red below is a route that is fine in `MemoryRepo` and cannot run in production, and the last
 * test is the control that proves the refusal is selective — a covered query passes and an undeclared
 * one does not, so the reds are not "everything fails because no index is enforced".
 *
 * Not modelled: ASCENDING/DESCENDING. A query that sorts ascending against an index declared descending
 * is accepted here and refused by Firestore; that half is counted separately in REVIEW-REPORT.md.
 */

const MANIFEST = JSON.parse(
  readFileSync(new URL('../../../../firestore.indexes.json', import.meta.url), 'utf8'),
) as { indexes: Array<{ collectionGroup: string; fields: Array<{ fieldPath: string }> }> }

async function firestoreFarm(): Promise<{ farm: Farm; db: FakeFirestore }> {
  const db = new FakeFirestore({ indexes: indexesFromManifest(MANIFEST) })
  const repo = new FirestoreRepo({ db: db as unknown as Firestore, now: () => FROZEN_NOW })
  return { farm: await startFarmOn(repo), db }
}

/** The seeded farm carries one greenhouse, occupied by cycle 4, so a second one has to be written. */
async function addGreenhouse3(farm: Farm): Promise<void> {
  await addRow(farm, 'greenhouses', '3', {
    code: 'GH03',
    name: 'صوبة 3',
    total_area_cm2: null,
    shelf_area_cm2: null,
    shelf_count: null,
    capacity_qty: null,
    capacity_unit: null,
    rent_amount_piastres: null,
    rent_period: null,
    is_owned: true,
    insulation_efficiency_bp: null,
    status_override: null,
  })
}

function stockItem(): Record<string, unknown> {
  return {
    name: 'صنف',
    category: 'compost',
    base_unit: 'kg',
    pack_size_milli: null,
    safety_stock_qty: 0,
    default_unit_cost_piastres: 900,
    supplier_id: null,
    is_active: true,
  }
}

const INVOICE_BODY = {
  customer_id: '1',
  issued_at: '2026-07-18T12:00:00.001Z',
  notes: 'فاتورة اختبار',
  lines: [{ cycle_id: '4', grade: 'A', qty_milli: 1_000_000, unit_price_piastres: 2000 }],
}

describe('routes on the deployed Firestore adapter', () => {
  it('creates a cycle, allocating its id and batch from meta/counters in one transaction', async () => {
    const { farm, db } = await firestoreFarm()
    await addGreenhouse3(farm)
    const res = await farm.request('POST', '/cycles', {
      body: {
        cycle_number: 'دورة Firestore',
        variety_id: '1',
        greenhouse_id: '3',
        start_date: '2026-07-18',
        setup_mode: 'new',
      },
      headers: { 'idempotency-key': 'fs-cycle-1' },
    })
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    const created = data<Record<string, unknown>>(res)
    expect(created['batch_id']).toBe('GH03-B2026-01')
    expect(created['status']).toBe('active')

    // The id comes from the same counter the cycle row advances: one read, one write, no gap.
    const counters = db.peek('meta', 'counters')?.['counters'] as Record<string, number>
    expect(counters['cycles']).toBe(Number(created['id']))

    const history = [...db.bucket('chamber_phase_history').entries()]
    expect(history).toHaveLength(1)
    expect(history[0]?.[1]['to_phase']).toBe('incubation')
    // `append` does not have one stamp set. Outside a transaction it is an insert-only write
    // (`api/lib/repo/firestore.ts:108`, the shape `audit_log` and `auth_attempts` get); inside one it is
    // `create`, which stamps the full standard set — `rev: 1`, `deleted_at: null`, `updated_*`
    // (`api/lib/repo/firestore.ts:279`, and `MemoryRepo.append` does the same). The phase row is written
    // inside the cycle-creation transaction, so it carries `rev`. `PLAN-backend.md` §2.2.8 makes the
    // collection append-only, so nothing ever reads that `rev`; the divergence is recorded as an open item
    // in REVIEW-REPORT.md §13 rather than papered over here.
    expect(history[0]?.[1]['rev']).toBe(1)
    expect(history[0]?.[1]['deleted_at']).toBeNull()
    expect(history[0]?.[1]['created_at']).toBe(FROZEN_NOW)
    await farm.close()
  })

  it('writes an invoice, its line, its audit row and the counter, then replays the same key', async () => {
    const { farm, db } = await firestoreFarm()
    await addWholesaleCustomer(farm)
    const res = await farm.request('POST', '/invoices', {
      body: INVOICE_BODY,
      headers: { 'idempotency-key': 'fs-invoice-1' },
    })
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    const invoice = data<Record<string, unknown>>(res)
    const invoiceId = String(invoice['id'])
    expect(invoice['invoice_no']).toBe('INV-2026-0001')
    expect(invoice['total_piastres']).toBe(2_000_000)

    expect(db.peek('invoices', invoiceId)?.['status']).toBe('issued')
    expect(db.peek('transactions', `${invoiceId}-1`)?.['line_no']).toBe(1)
    expect(db.peek('meta', 'counters')?.['counters']).toMatchObject({ invoice_seq_2026: 1 })
    const audits = [...db.bucket('audit_log').values()].filter(
      (row) => row['collection'] === 'invoices',
    )
    expect(audits).toHaveLength(1)

    const replay = await farm.request('POST', '/invoices', {
      body: INVOICE_BODY,
      headers: { 'idempotency-key': 'fs-invoice-1' },
    })
    expect(replay.status).toBe(200)
    expect(replay.headers.get('idempotent-replay')).toBe('true')
    expect([...db.bucket('invoices').keys()]).toEqual([invoiceId])
    await farm.close()
  })

  it('rolls the whole invoice transaction back when a line cycle is closed', async () => {
    // `api/routes/sales.ts:300` asserts each line's cycle is open after the counter bump and the
    // invoice create have already been buffered, so the refusal must take those with it — the thing
    // the in-memory double could not show because it applied writes eagerly.
    const { farm, db } = await firestoreFarm()
    await addWholesaleCustomer(farm)
    await addRow(farm, 'cycles', '77', {
      cycle_number: 'دورة مغلقة',
      variety_id: '1',
      greenhouse_id: '3',
      start_date: '2026-06-01',
      setup_mode: 'new',
      current_phase: 'closed',
      phase_start_date: '2026-06-01',
      active_flush: 1,
      status: 'closed',
      closed_at: FROZEN_NOW,
      closed_by: '1',
      close_note: null,
      amended_after_close: false,
    })
    const before = db.peek('meta', 'counters')
    const res = await farm.request('POST', '/invoices', {
      body: {
        ...INVOICE_BODY,
        issued_at: '2026-07-18T12:00:00.002Z',
        lines: [{ cycle_id: '77', grade: 'A', qty_milli: 1000, unit_price_piastres: 2000 }],
      },
      headers: { 'idempotency-key': 'fs-invoice-closed' },
    })
    expect(errorCode(res)).toBe('CYCLE_CLOSED')
    expect(db.peek('meta', 'counters')).toEqual(before)
    expect([...db.bucket('invoices').keys()]).toEqual([])
    expect([...db.bucket('transactions').keys()]).toEqual([])
    // The boot's own login audit row is in this collection; nothing from the failed invoice is.
    expect(
      [...db.bucket('audit_log').values()].filter(
        (row) => row['collection'] === 'invoices' || row['collection'] === 'transactions',
      ),
    ).toEqual([])
    await farm.close()
  })

  it('approves an expense and writes its audit row in the same transaction', async () => {
    const { farm, db } = await firestoreFarm()
    const created = await farm.request('POST', '/expenses', {
      body: {
        cycle_id: '4',
        expense_type: 'general',
        allocated_from: 'farm_overhead',
        amount_piastres: 150_000,
        occurred_at: '2026-07-15T09:00:00.001Z',
        payment_method: 'cash',
        status: 'pending_approval',
        petty_cash_id: '1',
      },
      headers: { 'idempotency-key': 'fs-expense-1' },
    })
    expect(created.status, JSON.stringify(created.body)).toBe(201)
    const id = String(data<Record<string, unknown>>(created)['id'])

    const approved = await farm.request('POST', `/expenses/${id}/approve`, {
      body: { decision: 'approve' },
    })
    expect(approved.status, JSON.stringify(approved.body)).toBe(200)
    expect(data<Record<string, unknown>>(approved)['status']).toBe('approved')
    expect(db.peek('expenses', id)?.['status']).toBe('approved')
    expect(db.peek('expenses', id)?.['rev']).toBe(2)
    const decisions = [...db.bucket('audit_log').values()].filter(
      (row) => row['action'] === 'approve',
    )
    expect(decisions).toHaveLength(1)
    await farm.close()
  })

  it('prices a stock issue from the deliveries it reads back through Firestore', async () => {
    const { farm } = await firestoreFarm()
    await addRow(farm, 'inventory_items', 'x-fs', stockItem())
    const received = await farm.request('POST', '/inventory/receive', {
      body: { item_id: 'x-fs', qty_milli: 5000, unit_cost_piastres: 1000 },
      headers: { 'idempotency-key': 'fs-receive' },
    })
    expect(received.status, JSON.stringify(received.body)).toBe(201)

    const issued = await farm.request('POST', '/inventory/issue', {
      body: { item_id: 'x-fs', cycle_id: '4', qty_milli: 2000 },
      headers: { 'idempotency-key': 'fs-issue' },
    })
    expect(issued.status, JSON.stringify(issued.body)).toBe(201)
    expect(data<Record<string, unknown>>(issued)['unit_cost_piastres']).toBe(1000)
    await farm.close()
  })

  it('lists the expense queue the supervisor opens first', async () => {
    // `api/lib/crud.ts` reads expenses sorted by `occurred_at` (`api/lib/resources.ts:580`), so
    // `?cycle_id=4&status=approved` needs [cycle_id, status, occurred_at]. The manifest declares
    // [cycle_id, occurred_at] and [status, occurred_at] — neither serves it, and index merging does
    // not apply once a sort is involved.
    const { farm } = await firestoreFarm()
    const res = await farm.get('/expenses?cycle_id=4&status=approved')
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    await farm.close()
  })

  it('closes a cycle, which first looks for draft expenses in that cycle', async () => {
    // `api/routes/cycles.ts:416` lists `cycle_id ==` plus `status in` ordered by `created_at`, so the
    // close path needs [cycle_id, status, created_at] on expenses.
    const { farm } = await firestoreFarm()
    const res = await farm.request('POST', '/cycles/4/close', {
      body: { close_note: 'إغلاق' },
      headers: { 'idempotency-key': 'fs-close-4' },
    })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    await farm.close()
  })

  it('serves the cycle P&L, every figure of which is a read over the seeded rows', async () => {
    // `cycleAggregates` (`api/lib/aggregate.ts:96`) pages production, transactions, labour_entries,
    // maintenance_logs and expenses by `created_at` behind one equality filter each; `listAll` forces
    // `sortField = rangeField ?? 'created_at'` (`api/lib/aggregate.ts:23`), so each of those needs a
    // [.., created_at] composite that the manifest does not carry.
    const { farm } = await firestoreFarm()
    await addCycle4Costs(farm)
    const res = await farm.get('/cycles/4/report/pl')
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    // The payload has no `totals`: §4.11 answers `pools` plus the two summary figures
    // (`api/routes/reports.ts:155`). The point of running it on this adapter is that the numbers are read
    // through a paged, index-dependent query rather than summed in memory, so the two figures below can only
    // be right if those reads ran: `materials` is the seeded issue (4000 qty_milli × 100000
    // unit_cost_piastres ÷ 1000) off `inventory_movements`, and `net_weight_g` is the seeded harvest
    // straight off `production`.
    const body = data<{ pools: Record<string, number>; by_grade: Array<{ net_weight_g: number }> }>(res)
    expect(body['pools']['materials']).toBe(400_000)
    expect(body['by_grade'][0]?.['net_weight_g']).toBe(1_234_567)
    await farm.close()
  })

  it('answers the invoice list, whose range filter and sort share one field', async () => {
    // The one report read the manifest really does cover: `customer_id ==` with a range on
    // `issued_at` sorted by `issued_at` is served by [customer_id, issued_at].
    const { farm } = await firestoreFarm()
    const res = await farm.get(
      '/invoices?customer_id=1&from=2026-07-01T00:00:00.001Z&to=2026-07-31T00:00:00.001Z',
    )
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    await farm.close()
  })

  it('answers the petty cash balance from four aggregate reads', async () => {
    // `api/routes/finance.ts:96-129` runs four `sum()` calls; every one is equality-only, so Firestore
    // merges single-field indexes and no composite is needed.
    const { farm } = await firestoreFarm()
    const res = await farm.get('/petty-cash/1/balance')
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const balance = data<{
      opening_balance_piastres: number
      transfers_in_piastres: number
      transfers_out_piastres: number
      cash_payments_piastres: number
      cash_expenses_piastres: number
      current_balance_piastres: number
    }>(res)
    expect(balance['current_balance_piastres']).toBe(
      balance['opening_balance_piastres'] +
        balance['transfers_in_piastres'] -
        balance['transfers_out_piastres'] +
        balance['cash_payments_piastres'] -
        balance['cash_expenses_piastres'],
    )
    await farm.close()
  })

  it('serves the dashboard, which reads across every collection at once', async () => {
    const { farm } = await firestoreFarm()
    const res = await farm.get(
      '/dashboard/kpis?from=2026-07-01T00:00:00.001Z&to=2026-07-18T23:00:00.001Z',
    )
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    await farm.close()
  })

  it('pages the audit log forward with the keyset cursor', async () => {
    const { farm, db } = await firestoreFarm()
    for (let i = 0; i < 5; i += 1) {
      db.seed('audit_log', `l${i}`, {
        action: 'create',
        collection: 'expenses',
        doc_id: `e${i}`,
        actor_user_id: '1',
        at: `2026-07-18T08:00:0${i}.000Z`,
        created_at: `2026-07-18T08:00:0${i}.000Z`,
      })
    }
    const seen: string[] = []
    let cursor: string | null = null
    for (let guard = 0; guard < 10; guard += 1) {
      const res = await farm.get(`/audit-log?limit=2${cursor === null ? '' : `&cursor=${cursor}`}`)
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      const page = res.body as { data: Array<{ id: string }>; next_cursor: string | null }
      seen.push(...page.data.map((row) => row.id))
      cursor = page.next_cursor
      if (cursor === null) {
        break
      }
    }
    // Reads come newest-first, so the seeded ids walk backwards. `l0` shares its `at` with the login
    // audit row the boot wrote: the tie has to be broken by the document id in the same direction, or
    // the row after the anchor is served twice.
    expect(seen.filter((id) => id.startsWith('l'))).toEqual(['l4', 'l3', 'l2', 'l1', 'l0'])
    expect(new Set(seen).size).toBe(seen.length)
    expect(cursor).toBeNull()
    await farm.close()
  })

  it('and the enforcement is selective — the control that makes the reds above mean something', async () => {
    const { farm, db } = await firestoreFarm()
    // (a) A read the manifest covers really does work over the enforced fake.
    await addRow(farm, 'expenses', 'covered', {
      cycle_id: '4',
      expense_type: 'general',
      allocated_from: 'farm_overhead',
      amount_piastres: 1000,
      occurred_at: '2026-07-15T09:00:00.000Z',
      payment_method: 'cash',
      status: 'approved',
      petty_cash_id: null,
      supplier_id: null,
      note: null,
      receipt_url: null,
    })
    const covered = await farm.get('/expenses?cycle_id=4&from=2026-07-01T00:00:00.000Z&to=2026-07-31T00:00:00.000Z')
    expect(covered.status, JSON.stringify(covered.body)).toBe(200)
    expect(data<Array<Record<string, unknown>>>(covered)).toHaveLength(1)
    // (b) A read nobody declared really does fail.
    await expect(
      db
        .collection('expenses')
        .where('note', '==', 'x')
        .orderBy('occurred_at', 'asc')
        .limit(10)
        .get(),
    ).rejects.toThrow(/requires a composite index \[note, occurred_at\]/)
    await farm.close()
  })
})
