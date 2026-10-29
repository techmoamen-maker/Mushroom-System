import { parseNumberField } from '@/src/components/primitives/NumberField'
import { COPY } from '@/src/lib/i18n'
import { farmInstant, isoDateParts } from '@/src/lib/format'
import type { ExpenseDoc } from '@/src/lib/data/schema/group-finance'
import type { PettyCashDoc } from '@/src/lib/data/schema/group-inventory'

/**
 * The expense view and the `POST /expenses` / decision bodies (PLAN §4.19), typed against
 * `api/lib/resources.ts:538` (`expenseConfig`) and `api/routes/finance.ts:27`.
 *
 * `expenseConfig.fields` is a whitelist and `crud.ts:211` refuses anything outside it, so
 * the body below carries the server's own field names and nothing else. The five entries in
 * `expenseConfig.required` are all sent, which is why a farm-level cost still has to name a
 * cycle even though `ExpenseDoc.cycle_id` is nullable — recorded as a Backend ask.
 */

export type ExpenseRow = ExpenseDoc & { id: string }
export type PettyCashRow = PettyCashDoc & { id: string }

/** The seven values `EXPENSE_TYPES` (`resources.ts:47`) accepts. */
export const EXPENSE_TYPES: readonly ExpenseDoc['expense_type'][] = [
  'materials',
  'labour',
  'rent',
  'utilities',
  'maintenance',
  'general',
  'other',
]

export const EXPENSE_TYPE_LABELS: Record<ExpenseDoc['expense_type'], string> = COPY.expenseTypes

/**
 * An expense is either charged to one cycle (`direct`) or sits in the farm's overhead pool
 * the allocation report splits later. The other three values in the server's enum are
 * allocation *bases* the P&L uses, not choices the farmer makes — they are labelled here so
 * a stored row never renders blank.
 */
export const EXPENSE_ALLOCATION_CHOICES: readonly ExpenseDoc['allocated_from'][] = ['direct', 'farm_overhead']

export const EXPENSE_ALLOCATION_LABELS: Record<ExpenseDoc['allocated_from'], string> = {
  direct: COPY.expense.direct,
  farm_overhead: COPY.expense.overhead,
  rent: COPY.reports.rent,
  depreciation: COPY.reports.depreciation,
  utilities: COPY.reports.utilities,
}

/** `PAYMENT_METHODS` for an expense (`resources.ts:58`) — no wallet: cash leaves a box. */
export const EXPENSE_PAYMENT_METHODS: readonly ExpenseDoc['payment_method'][] = ['cash', 'bank', 'cheque']

export const EXPENSE_PAYMENT_LABELS: Record<ExpenseDoc['payment_method'], string> = {
  cash: COPY.paymentMethods.cash,
  bank: COPY.paymentMethods.bank,
  cheque: COPY.paymentMethods.cheque,
}

export const EXPENSE_STATUSES: readonly ExpenseDoc['status'][] = ['draft', 'pending_approval', 'approved', 'rejected']

export const EXPENSE_STATUS_LABELS: Record<ExpenseDoc['status'], string> = COPY.expenseStatus

export const EXPENSE_STATUS_TONE: Record<ExpenseDoc['status'], 'neutral' | 'warning' | 'success' | 'danger'> = {
  draft: 'neutral',
  pending_approval: 'warning',
  approved: 'success',
  rejected: 'danger',
}

/** A row is decidable while it is neither approved nor rejected — the state the server checks. */
export function isPending(row: ExpenseRow): boolean {
  return row.status === 'pending_approval' || row.status === 'draft'
}

/** Newest business date first; a queued row carries the date the farmer picked. */
export function expenseRows(rows: readonly ExpenseRow[]): ExpenseRow[] {
  return [...rows].sort((left, right) => (left.occurred_at < right.occurred_at ? 1 : left.occurred_at > right.occurred_at ? -1 : 0))
}

export interface ExpenseDraft {
  cycleId: string
  type: ExpenseDoc['expense_type'] | ''
  allocatedFrom: ExpenseDoc['allocated_from']
  amountEgp: string
  date: string
  method: ExpenseDoc['payment_method'] | ''
  pettyCashId: string
  note: string
}

export type ExpenseFieldError = 'cycleId' | 'type' | 'amount' | 'date' | 'method'

/**
 * `expenseConfig.required` names the five fields; `allocated_from`, `petty_cash_id` and
 * `status` are optional but always sent, because the pending-approval queue is the state a
 * new entry must land in — the server never guesses it (`resources.ts:554`).
 */
export function expenseBody(draft: ExpenseDraft): {
  errors: Partial<Record<ExpenseFieldError, string>>
  body: Record<string, unknown> | null
} {
  const errors: Partial<Record<ExpenseFieldError, string>> = {}
  if (draft.cycleId === '') {
    errors.cycleId = COPY.expense.pickCycle
  }
  if (draft.type === '') {
    errors.type = COPY.expense.pickType
  }
  const amount = parseNumberField('money', draft.amountEgp)
  if (amount === null || amount <= 0) {
    errors.amount = COPY.expense.errAmount
  }
  if (isoDateParts(draft.date) === null) {
    errors.date = COPY.fields.errIncomplete
  }
  if (draft.method === '') {
    errors.method = COPY.expense.pickMethod
  }
  if (Object.keys(errors).length > 0) {
    return { errors, body: null }
  }
  const note = draft.note.trim()
  return {
    errors,
    body: {
      cycle_id: draft.cycleId,
      expense_type: draft.type,
      allocated_from: draft.allocatedFrom,
      amount_piastres: amount ?? 0,
      occurred_at: farmInstant(draft.date),
      payment_method: draft.method,
      petty_cash_id: draft.method === 'cash' && draft.pettyCashId !== '' ? draft.pettyCashId : null,
      status: 'pending_approval',
      ...(note === '' ? {} : { note }),
    },
  }
}

/** `decisionSchema` (`finance.ts`): the two words the approve endpoint takes. */
export function decisionBody(decision: 'approve' | 'reject', note: string): { decision: 'approve' | 'reject'; note?: string } {
  const trimmed = note.trim()
  return trimmed === '' ? { decision } : { decision, note: trimmed }
}
