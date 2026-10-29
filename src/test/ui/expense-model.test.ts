import { describe, expect, it } from 'vitest'
import { COPY } from '@/src/lib/i18n'
import { isIsoUtc } from '@/api/lib/validate'
import {
  EXPENSE_ALLOCATION_CHOICES,
  EXPENSE_ALLOCATION_LABELS,
  EXPENSE_PAYMENT_LABELS,
  EXPENSE_PAYMENT_METHODS,
  EXPENSE_STATUSES,
  EXPENSE_STATUS_LABELS,
  EXPENSE_TYPES,
  EXPENSE_TYPE_LABELS,
  decisionBody,
  expenseBody,
  expenseRows,
  isPending,
  type ExpenseDraft,
  type ExpenseRow,
} from '@/src/lib/expenseModel'
import { expenseRow } from './farm'

/**
 * PLAN §4.19 against `api/lib/resources.ts:538` (`expenseConfig`) and
 * `api/routes/finance.ts:27` (the decision endpoint). The route refuses a field it does not
 * know, so the body built here is the whole contract: the five required names, the server's
 * own enum spellings, and nothing else.
 */

const DATED = '2026-10-23'

function draft(overrides: Partial<ExpenseDraft> = {}): ExpenseDraft {
  return {
    cycleId: '41',
    type: 'materials',
    allocatedFrom: 'direct',
    amountEgp: '420.00',
    date: DATED,
    method: 'cash',
    pettyCashId: '',
    note: '',
    ...overrides,
  }
}

describe('expenseBody (§4.19)', () => {
  it('sends the five required fields and lands the row in the approval queue', () => {
    const built = expenseBody(draft())
    expect(built.errors).toEqual({})
    expect(built.body).toEqual({
      cycle_id: '41',
      expense_type: 'materials',
      allocated_from: 'direct',
      amount_piastres: 42_000,
      occurred_at: '2026-10-23T12:00:00.001Z',
      payment_method: 'cash',
      petty_cash_id: null,
      status: 'pending_approval',
    })
    // `occurred_at` is an instant the server's validator admits, not a bare date.
    expect(isIsoUtc(String(built.body?.['occurred_at']))).toBe(true)
  })

  it('names each missing field with the copy §4.19 asks for', () => {
    const built = expenseBody(draft({ cycleId: '', type: '', amountEgp: '0', date: '', method: '' }))
    expect(built.body).toBeNull()
    expect(built.errors).toEqual({
      cycleId: COPY.expense.pickCycle,
      type: COPY.expense.pickType,
      amount: COPY.expense.errAmount,
      date: COPY.fields.errIncomplete,
      method: COPY.expense.pickMethod,
    })
  })

  it('binds a cash entry to the box it came from and drops that box for a bank payment', () => {
    expect(expenseBody(draft({ pettyCashId: '81' })).body).toMatchObject({ petty_cash_id: '81' })
    expect(expenseBody(draft({ method: 'bank', pettyCashId: '81' })).body).toMatchObject({ petty_cash_id: null })
  })

  it('omits a blank note instead of storing an empty string', () => {
    expect(expenseBody(draft({ note: '   ' })).body).not.toHaveProperty('note')
    expect(expenseBody(draft({ note: ' صيانة الشفاط ' })).body).toMatchObject({ note: 'صيانة الشفاط' })
  })
})

describe('decisionBody (§4.19)', () => {
  it('sends the one word the endpoint reads, and a note only when there is one', () => {
    expect(decisionBody('approve', '')).toEqual({ decision: 'approve' })
    expect(decisionBody('reject', ' مش معتمد ')).toEqual({ decision: 'reject', note: 'مش معتمد' })
  })
})

describe('the lists the screen renders (§4.19)', () => {
  it('orders the newest business date first', () => {
    const rows: ExpenseRow[] = [
      expenseRow({ id: '1', occurred_at: '2026-10-01T12:00:00.001Z' }),
      expenseRow({ id: '2', occurred_at: '2026-10-23T12:00:00.001Z' }),
    ]
    expect(expenseRows(rows).map((row) => row.id)).toEqual(['2', '1'])
  })

  it('keeps a row decidable until the server has recorded a decision', () => {
    expect(isPending(expenseRow())).toBe(true)
    expect(isPending(expenseRow({ status: 'draft' }))).toBe(true)
    expect(isPending(expenseRow({ status: 'approved' }))).toBe(false)
    expect(isPending(expenseRow({ status: 'rejected' }))).toBe(false)
  })

  it('labels every value the server can store, so a row never renders blank', () => {
    // `expenseConfig` enums are the authority; a stored row that had no label would show the
    // farmer an empty cell, which reads as a missing number rather than an unlabelled state.
    expect([...EXPENSE_TYPES].sort()).toEqual(['general', 'labour', 'maintenance', 'materials', 'other', 'rent', 'utilities'])
    expect([...EXPENSE_STATUSES].sort()).toEqual(['approved', 'draft', 'pending_approval', 'rejected'])
    expect(EXPENSE_ALLOCATION_CHOICES).toEqual(['direct', 'farm_overhead'])
    expect(EXPENSE_PAYMENT_METHODS).toEqual(['cash', 'bank', 'cheque'])
    for (const type of EXPENSE_TYPES) {
      expect(EXPENSE_TYPE_LABELS[type]).toBeTruthy()
      expect(EXPENSE_TYPE_LABELS[type]).toBe(COPY.expenseTypes[type])
    }
    for (const status of EXPENSE_STATUSES) {
      expect(EXPENSE_STATUS_LABELS[status]).toBeTruthy()
    }
    // The three allocation bases only the P&L writes still have a name for the list.
    for (const value of ['direct', 'farm_overhead', 'rent', 'depreciation', 'utilities'] as const) {
      expect(EXPENSE_ALLOCATION_LABELS[value]).toBeTruthy()
    }
  })
})
