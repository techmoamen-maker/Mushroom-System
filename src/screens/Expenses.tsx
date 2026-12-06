import { useState } from 'react'
import { Link } from 'react-router-dom'
import { COPY } from '@/src/lib/i18n'
import { formatEgp } from '@/src/lib/money'
import { formatDate, isoDateToday, moneyEgp } from '@/src/lib/format'
import type { ChamberRow, CycleRow } from '@/src/lib/chambers'
import { dedupeCycles, LOCAL_ID_PREFIX, localRecordId } from '@/src/lib/cycleRules'
import { isLocalId } from '@/src/lib/salesModel'
import {
  EXPENSE_ALLOCATION_CHOICES,
  EXPENSE_ALLOCATION_LABELS,
  EXPENSE_PAYMENT_LABELS,
  EXPENSE_PAYMENT_METHODS,
  EXPENSE_STATUSES,
  EXPENSE_TYPE_LABELS,
  EXPENSE_TYPES,
  EXPENSE_STATUS_LABELS,
  EXPENSE_STATUS_TONE,
  decisionBody,
  expenseBody,
  expenseRows,
  isPending,
  type ExpenseFieldError,
  type PettyCashRow,
  type ExpenseRow,
} from '@/src/lib/expenseModel'
import { fetchPettyCashBalance, postExpenseDecision, type PettyCashBalance } from '@/src/hooks/api'
import { useApiResource } from '@/src/hooks/useApiResource'
import { useCollection, usePendingDocIds } from '@/src/hooks/useRecords'
import { useSyncSnapshot } from '@/src/hooks/useSyncState'
import { useSession } from '@/src/hooks/useSession'
import { useAction, useWrite } from '@/src/hooks/useWrites'
import { getRuntime } from '@/src/hooks/runtime'
import { Bdi } from '@/src/components/Bdi'
import { Button } from '@/src/components/primitives/Button'
import { ConfirmDialog } from '@/src/components/primitives/ConfirmDialog'
import { DataTable, type Column } from '@/src/components/primitives/DataTable'
import { EmptyState } from '@/src/components/primitives/EmptyState'
import { NumberField } from '@/src/components/primitives/NumberField'
import { Select, type Option } from '@/src/components/primitives/Select'
import { TextArea } from '@/src/components/primitives/TextField'
import { DatePicker } from '@/src/components/primitives/DatePicker'
import { Card, Chip, ScreenTitle, SectionTitle } from '@/src/components/primitives/Surface'

/**
 * `/expenses` — PLAN §4.19. Rows come from the cache; an entry is a generic CRUD create, so it
 * rides the durable outbox and queues offline. The petty-cash balance is `GET
 * /petty-cash/:id/balance`, a server figure: offline it says it needs a connection instead of
 * showing a client sum of cached movements (FE-5).
 *
 * Approve/reject are gated on the server's `expenses.approve` permission — the permission table
 * (`api/lib/permissions.ts`) grants it to four roles, not the owner alone as §4.19's wording
 * suggests, and the permission string is the authority (Deviation, reported with F5).
 */

type Filter = 'all' | (typeof EXPENSE_STATUSES)[number]

export function ExpensesScreen(): React.JSX.Element {
  const runtime = getRuntime()
  const snapshot = useSyncSnapshot()
  const session = useSession()
  const writes = useWrite()
  const action = useAction()

  const expenses = useCollection<ExpenseRow>('expenses')
  const pettyCash = useCollection<PettyCashRow>('petty_cash')
  const cycles = useCollection<CycleRow>('cycles')
  const chambers = useCollection<ChamberRow>('greenhouses')
  const pending = usePendingDocIds('expenses')

  const [cycleId, setCycleId] = useState('')
  const [type, setType] = useState<ExpenseRow['expense_type'] | ''>('')
  const [allocatedFrom, setAllocatedFrom] = useState<ExpenseRow['allocated_from']>('direct')
  const [amountEgp, setAmountEgp] = useState('')
  const [date, setDate] = useState(isoDateToday)
  const [method, setMethod] = useState<ExpenseRow['payment_method'] | ''>('')
  const [pettyCashId, setPettyCashId] = useState('')
  const [note, setNote] = useState('')
  const [errors, setErrors] = useState<Partial<Record<ExpenseFieldError, string>>>({})
  const [filter, setFilter] = useState<Filter>('all')
  const [showForm, setShowForm] = useState(false)
  const [editing, setEditing] = useState<ExpenseRow | null>(null)
  const [deleting, setDeleting] = useState<ExpenseRow | null>(null)
  const [decided, setDecided] = useState<string | null>(null)

  const rows = expenseRows(expenses.rows)
  const shown = filter === 'all' ? rows : rows.filter((row) => row.status === filter)
  const canCreate = session.canAny(['expenses.create'])
  const canApprove = session.canAny(['expenses.approve'])

  const cycleOptions: Option[] = dedupeCycles(cycles.rows)
    .filter((cycle) => !cycle.id.startsWith(LOCAL_ID_PREFIX))
    .filter((cycle) => cycle.status === 'active' || cycle.status === 'closed')
    .map((cycle) => ({
      value: cycle.id,
      label: cycle.batch_id ?? cycle.cycle_number,
      hint: chambers.rows.find((chamber) => chamber.id === cycle.greenhouse_id)?.code,
    }))

  const cashOptions: Option[] = pettyCash.rows
    .filter((account) => account.is_active && !account.id.startsWith(LOCAL_ID_PREFIX))
    .map((account) => ({ value: account.id, label: account.name }))

  const balance = useApiResource(
    (api) => fetchPettyCashBalance(api, pettyCashId),
    [pettyCashId],
    { enabled: pettyCashId !== '' && snapshot.reachable },
  )

  const submit = async (): Promise<void> => {
    const built = expenseBody({ cycleId, type, allocatedFrom, amountEgp, date, method, pettyCashId, note })
    setErrors(built.errors)
    const rawBody = built.body
    if (rawBody === null) {
      return
    }
    // The create body carries `status: 'pending_approval'` and every required
    // field. A PATCH must not restate `status` (the server locks it once
    // decided) nor touch the locked fields of an approved/rejected row
    // (server `guardUpdate`: ALREADY_DECIDED), so edits send a minimal patch.
    let body: Record<string, unknown> | null = rawBody
    if (editing !== null) {
      const mutable: Record<string, unknown> = {
        occurred_at: rawBody['occurred_at'],
        payment_method: rawBody['payment_method'],
        petty_cash_id: rawBody['petty_cash_id'],
      }
      if (rawBody['note'] !== undefined) {
        mutable['note'] = rawBody['note']
      }
      if (!isPending(editing)) {
        body = mutable
      } else {
        body = {
          cycle_id: rawBody['cycle_id'],
          expense_type: rawBody['expense_type'],
          allocated_from: rawBody['allocated_from'],
          amount_piastres: rawBody['amount_piastres'],
          ...mutable,
        }
      }
    }
    const online = snapshot.reachable && navigator.onLine
    const queued = await writes.write(
      editing === null
        ? { collection: 'expenses', op: 'create', docId: localRecordId(), payload: body }
        : { collection: 'expenses', op: 'update', docId: editing.id, payload: body, ifMatch: editing.rev ?? null },
      {
        success:
          editing === null
            ? online
              ? COPY.expense.saved
              : COPY.expense.queued
            : online
              ? COPY.expense.expenseUpdated
              : COPY.expense.expenseUpdatedQueued,
      },
    )
    if (!queued) {
      return
    }
    setCycleId('')
    setType('')
    setAllocatedFrom('direct')
    setAmountEgp('')
    setMethod('')
    setPettyCashId('')
    setNote('')
    setEditing(null)
    setShowForm(false)
  }

  function startEdit(row: ExpenseRow): void {
    setEditing(row)
    setCycleId(row.cycle_id ?? '')
    setType(row.expense_type)
    setAllocatedFrom(row.allocated_from)
    setAmountEgp(formatEgp(row.amount_piastres))
    setDate(row.occurred_at.slice(0, 10))
    setMethod(row.payment_method)
    setPettyCashId(row.petty_cash_id ?? '')
    setNote(row.note ?? '')
    setErrors({})
    setShowForm(true)
  }

  const confirmDelete = async (): Promise<void> => {
    if (deleting === null) {
      return
    }
    await writes.write(
      { collection: 'expenses', op: 'delete', docId: deleting.id, payload: null, ifMatch: deleting.rev ?? null },
      { success: COPY.expense.expenseDeleted },
    )
    setDeleting(null)
  }

  const decide = async (row: ExpenseRow, decision: 'approve' | 'reject'): Promise<void> => {
    setDecided(row.id)
    const result = await action.run((api) => postExpenseDecision(api, row.id, decisionBody(decision, '')), {
      needsConnection: COPY.expense.balanceNeedsConnection,
      collection: 'expenses',
      guards: {
        APPROVAL_LIMIT_EXCEEDED: COPY.expense.limitExceeded,
        ALREADY_DECIDED: COPY.expense.alreadyDecided,
      },
    })
    setDecided(null)
    if (result === null) {
      return
    }
    runtime.toast('success', COPY.expense.decided)
  }

  const columns: Column<ExpenseRow>[] = [
    {
      key: 'date',
      header: COPY.expense.date,
      cell: (row) => <Bdi className="tabular-nums">{formatDate(row.occurred_at)}</Bdi>,
    },
    {
      key: 'type',
      header: COPY.expense.category,
      cell: (row) => <Chip>{EXPENSE_TYPE_LABELS[row.expense_type]}</Chip>,
    },
    {
      key: 'amount',
      header: COPY.expense.amount,
      align: 'end',
      cell: (row) => <Bdi className="font-semibold tabular-nums">{moneyEgp(row.amount_piastres)}</Bdi>,
    },
    {
      key: 'source',
      header: COPY.expense.allocated,
      cell: (row) => <span className="text-sm">{EXPENSE_ALLOCATION_LABELS[row.allocated_from]}</span>,
    },
    {
      key: 'status',
      header: COPY.expense.status,
      cell: (row) => <Chip tone={EXPENSE_STATUS_TONE[row.status]}>{EXPENSE_STATUS_LABELS[row.status]}</Chip>,
    },
    {
      key: 'decision',
      header: COPY.expense.approve,
      cell: (row) =>
        canApprove && isPending(row) ? (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="primary"
              loading={decided === row.id && action.busy}
              onClick={() => {
                void decide(row, 'approve')
              }}
            >
              {COPY.expense.approve}
            </Button>
            <Button
              variant="secondary"
              disabled={action.busy}
              onClick={() => {
                void decide(row, 'reject')
              }}
            >
              {COPY.expense.reject}
            </Button>
          </div>
        ) : (
          <span className="text-xs text-ink-3">{COPY.common.notAvailable}</span>
        ),
    },
    {
      key: 'actions',
      header: COPY.expense.editEntry,
      cell: (row) =>
        !canCreate ? (
          <span className="text-xs text-ink-3">{COPY.common.notAvailable}</span>
        ) : isLocalId(row.id) ? (
          <span className="text-xs text-ink-3">{COPY.sync.pendingCount}</span>
        ) : (
          <span className="flex flex-wrap gap-2">
            <Button variant="ghost" onClick={() => startEdit(row)}>
              {COPY.expense.editEntry}
            </Button>
            <Button variant="secondary" onClick={() => setDeleting(row)}>
              {COPY.common.delete}
            </Button>
          </span>
        ),
    },
  ]

  const editLocked = editing !== null && !isPending(editing)

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <ScreenTitle subtitle={snapshot.reachable ? null : COPY.expense.offline}>{COPY.expense.title}</ScreenTitle>
        {canCreate ? (
          <Button
            variant="primary"
            onClick={() => {
              setCycleId('')
              setType('')
              setAllocatedFrom('direct')
              setAmountEgp('')
              setMethod('')
              setPettyCashId('')
              setNote('')
              setEditing(null)
              setShowForm((current) => !current)
            }}
            aria-expanded={showForm}
          >
            {COPY.expense.entry}
          </Button>
        ) : null}
      </div>

      <div className="flex flex-wrap gap-2" role="group" aria-label={COPY.expense.status}>
        <Button
          variant={filter === 'all' ? 'primary' : 'secondary'}
          aria-pressed={filter === 'all'}
          onClick={() => setFilter('all')}
        >
          {`${COPY.common.all} `}
          <Bdi className="tabular-nums">{rows.length}</Bdi>
        </Button>
        {EXPENSE_STATUSES.filter((status) => rows.some((row) => row.status === status)).map((status) => (
          <Button
            key={status}
            variant={filter === status ? 'primary' : 'secondary'}
            aria-pressed={filter === status}
            onClick={() => setFilter(status)}
          >
            {EXPENSE_STATUS_LABELS[status]}
          </Button>
        ))}
      </div>

      {showForm ? (
        <Card as="section" className="flex flex-col gap-3">
          <SectionTitle id="expense-form">{editing === null ? COPY.expense.entry : COPY.expense.editEntry}</SectionTitle>
          {editLocked ? (
            <p role="status" aria-live="polite" className="text-sm font-semibold text-warning">
              {COPY.expense.lockedNote}
            </p>
          ) : null}

          <div className="flex flex-wrap gap-2" role="group" aria-label={COPY.expense.category}>
            {EXPENSE_TYPES.map((option) => (
              <Button
                key={option}
                variant={type === option ? 'primary' : 'secondary'}
                aria-pressed={type === option}
                disabled={editLocked}
                onClick={() => setType(option)}
              >
                {EXPENSE_TYPE_LABELS[option]}
              </Button>
            ))}
          </div>
          {errors.type === undefined ? null : (
            <p role="alert" aria-live="assertive" className="text-sm font-semibold text-danger-strong">
              {errors.type}
            </p>
          )}

          <Select
            id="expense-cycle"
            label={COPY.expense.cycle}
            value={cycleId}
            options={cycleOptions}
            required
            placeholder={COPY.expense.pickCycle}
            error={errors.cycleId ?? null}
            disabled={editLocked}
            onChange={setCycleId}
          />

          <div className="flex flex-wrap gap-2" role="group" aria-label={COPY.expense.allocated}>
            {EXPENSE_ALLOCATION_CHOICES.map((option) => (
              <Button
                key={option}
                variant={allocatedFrom === option ? 'primary' : 'secondary'}
                aria-pressed={allocatedFrom === option}
                disabled={editLocked}
                onClick={() => setAllocatedFrom(option)}
              >
                {EXPENSE_ALLOCATION_LABELS[option]}
              </Button>
            ))}
          </div>

          <NumberField
            id="expense-amount"
            mode="money"
            label={COPY.expense.amount}
            unit={COPY.common.egp}
            required
            value={amountEgp}
            error={errors.amount ?? null}
            disabled={editLocked}
            onValueChange={setAmountEgp}
          />

          <DatePicker id="expense-date" label={COPY.expense.date} value={date} required error={errors.date ?? null} onValueChange={setDate} />

          <div className="flex flex-wrap gap-2" role="group" aria-label={COPY.expense.payMethod}>
            {EXPENSE_PAYMENT_METHODS.map((option) => (
              <Button
                key={option}
                variant={method === option ? 'primary' : 'secondary'}
                aria-pressed={method === option}
                onClick={() => setMethod(option)}
              >
                {EXPENSE_PAYMENT_LABELS[option]}
              </Button>
            ))}
          </div>
          {errors.method === undefined ? null : (
            <p role="alert" aria-live="assertive" className="text-sm font-semibold text-danger-strong">
              {errors.method}
            </p>
          )}

          {method === 'cash' ? (
            <Select
              id="expense-petty-cash"
              label={COPY.expense.pettyCash}
              value={pettyCashId}
              options={cashOptions}
              placeholder={COPY.common.none}
              hint={COPY.common.optional}
              onChange={setPettyCashId}
            />
          ) : null}

          {pettyCashId === '' ? null : (
            <BalanceLine online={snapshot.reachable} status={balance.status} value={balance.data} onRetry={balance.reload} />
          )}

          <TextArea
            id="expense-note"
            label={COPY.expense.note}
            value={note}
            placeholder={COPY.common.optional}
            maxLength={1000}
            onValueChange={setNote}
          />

          <div className="flex flex-wrap gap-2">
            <Button variant="primary" block loading={writes.busy} onClick={() => void submit()}>
              {COPY.expense.entry}
            </Button>
            <Button
              variant="secondary"
              disabled={writes.busy}
              onClick={() => {
                setShowForm(false)
                setEditing(null)
                setErrors({})
              }}
            >
              {COPY.common.cancel}
            </Button>
          </div>
        </Card>
      ) : null}

      <ConfirmDialog
        open={deleting !== null}
        title={COPY.expense.deleteExpenseConfirm}
        body={COPY.expense.deleteExpenseHelp}
        confirmLabel={COPY.common.delete}
        destructive
        busy={writes.busy}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleting(null)}
      />

      <DataTable
        caption={COPY.expense.list}
        columns={columns}
        rows={shown}
        rowKey={(row) => row.id}
        loading={expenses.loading}
        offline={!snapshot.reachable}
        pendingKeys={pending}
        onRetry={() => {
          void runtime.refresh({ collection: 'expenses' })
        }}
        empty={<EmptyState title={COPY.expense.empty} helper={COPY.expense.offline} />}
      />

      <Link to="/sales" className="inline-flex min-h-[var(--size-touch)] items-center font-semibold text-gold-400">
        {COPY.sales.title}
      </Link>
    </div>
  )
}

/** The server's own figure, or the honest reason it is not on screen. */
function BalanceLine({
  online,
  status,
  value,
  onRetry,
}: {
  online: boolean
  status: 'loading' | 'success' | 'empty' | 'error' | 'offline'
  value: PettyCashBalance | null
  onRetry: () => void
}): React.JSX.Element {
  if (!online || status === 'offline' || status === 'error') {
    return (
      <p role="status" aria-live="polite" className="flex flex-wrap items-center gap-2 text-sm text-ink-2">
        {COPY.expense.balanceNeedsConnection}
        <Button variant="ghost" onClick={onRetry}>
          {COPY.common.retry}
        </Button>
      </p>
    )
  }
  if (status === 'loading' || value === null) {
    return (
      <p role="status" aria-live="polite" className="text-sm text-ink-2">
        {COPY.common.loading}
      </p>
    )
  }
  return (
    <p className="flex flex-wrap items-center gap-2 text-sm text-ink-2">
      <span>{COPY.expense.balance}</span>
      <Bdi className="font-semibold tabular-nums">{moneyEgp(value.current_balance_piastres)}</Bdi>
    </p>
  )
}
