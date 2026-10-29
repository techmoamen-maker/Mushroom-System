import type { AppendOnlyFields, Grade, StoredFields } from './conventions'

export type InvoiceStatus = 'draft' | 'issued' | 'partially_paid' | 'paid' | 'void'

export interface InvoiceDoc extends StoredFields {
  invoice_no: string | null
  customer_id: string
  issued_at: string
  due_date: string
  payment_terms_days: number
  status: InvoiceStatus
  dispatch_note_no: string | null
  notes: string | null
}

export interface TransactionDoc extends StoredFields {
  invoice_id: string
  customer_id: string
  cycle_id: string
  grade: Grade
  qty_milli: number
  unit_price_piastres: number
  is_return: boolean
  return_reason: string | null
  waste_category: string | null
}

export interface PaymentDoc extends AppendOnlyFields {
  direction: 'in' | 'out'
  party_type: 'customer' | 'supplier'
  party_id: string
  invoice_id: string | null
  expense_id: string | null
  amount_piastres: number
  method: 'cash' | 'bank' | 'cheque' | 'wallet'
  petty_cash_id: string | null
  occurred_at: string
  reference: string | null
}

export interface ExpenseDoc extends StoredFields {
  cycle_id: string | null
  expense_type: 'materials' | 'labour' | 'rent' | 'utilities' | 'maintenance' | 'general' | 'other'
  allocated_from: 'direct' | 'farm_overhead' | 'rent' | 'depreciation' | 'utilities'
  amount_piastres: number
  occurred_at: string
  payment_method: 'cash' | 'bank' | 'cheque'
  petty_cash_id: string | null
  supplier_id: string | null
  status: 'draft' | 'pending_approval' | 'approved' | 'rejected'
  approved_by: string | null
  approved_at: string | null
  note: string | null
  receipt_url: string | null
}

export interface LabourEntryDoc extends AppendOnlyFields {
  employee_id: string
  cycle_id: string | null
  chamber_id: string
  kind: 'hourly' | 'piece' | 'daily'
  hours_milli: number | null
  qty_milli: number | null
  amount_piastres: number
  work_date: string
  note: string | null
}

export interface PayrollEntryDoc extends StoredFields {
  employee_id: string
  period: string
  amount_piastres: number
  status: 'due' | 'paid'
  paid_at: string | null
  petty_cash_id: string | null
}

export interface UtilityReadingDoc extends StoredFields {
  chamber_id: string
  utility: 'electricity' | 'water' | 'diesel'
  period: string
  qty_milli: number
  unit: string
  amount_piastres: number
  meter_id: string | null
}
