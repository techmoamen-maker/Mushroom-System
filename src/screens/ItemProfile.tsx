import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { COPY } from '@/src/lib/i18n'
import { formatEgp } from '@/src/lib/money'
import { formatDate, qtyMilliUnits, qtyWithUnit } from '@/src/lib/format'
import type { WasteCategory } from '@/src/lib/data/schema/group-cycles'
import type { UserDoc } from '@/src/lib/data/schema/group-identity'
import {
  CATEGORY_LABELS,
  MOVEMENT_LABELS,
  UNIT_LABEL,
  adjustBody,
  itemBody,
  qtyMode,
  signedMovement,
  sortedMovements,
  wasteBody,
  type AdjustDirection,
  type MovementRow,
  type StockItemRow,
} from '@/src/lib/inventoryModel'
import { postInventory } from '@/src/hooks/api'
import { useCollection } from '@/src/hooks/useRecords'
import { getRuntime } from '@/src/hooks/runtime'
import { useSession } from '@/src/hooks/useSession'
import { useSyncSnapshot } from '@/src/hooks/useSyncState'
import { useAction, useWrite } from '@/src/hooks/useWrites'
import { Bdi } from '@/src/components/Bdi'
import { Button } from '@/src/components/primitives/Button'
import { ConfirmDialog } from '@/src/components/primitives/ConfirmDialog'
import { DataTable, type Column } from '@/src/components/primitives/DataTable'
import { EmptyState } from '@/src/components/primitives/EmptyState'
import { NumberField } from '@/src/components/primitives/NumberField'
import { Select } from '@/src/components/primitives/Select'
import { TextField } from '@/src/components/primitives/TextField'
import { Card, Chip, ScreenTitle, SectionTitle } from '@/src/components/primitives/Surface'

/**
 * `/inventory/item/:id` — PLAN §4.14. The movement history is the cache; the two write
 * panels are the server's `adjust` and `waste` actions. A stock movement cannot be
 * queued (`create: null` on the resource), so both refuse offline with the real reason,
 * and the balance itself is never shown as a client-side sum of these rows (FE-5).
 */

const WASTE_CATEGORIES: WasteCategory[] = ['disease', 'mold', 'environmental', 'transport', 'storage', 'other']

const GUARDS: Record<string, string> = {
  STOCK_INSUFFICIENT: COPY.inventory.stockInsufficient,
  REASON_REQUIRED: COPY.inventory.reasonRequired,
}

type UserRow = UserDoc & { id: string }

type PanelKind = 'adjust' | 'waste'

interface PanelErrors {
  qty?: string
  direction?: string
  category?: string
  reason?: string
}

export function ItemProfileScreen(): React.JSX.Element {
  const params = useParams<{ id: string }>()
  const id = params.id ?? ''
  const runtime = getRuntime()
  const snapshot = useSyncSnapshot()
  const session = useSession()
  const items = useCollection<StockItemRow>('inventory_items')
  const movements = useCollection<MovementRow>('inventory_movements')
  const users = useCollection<UserRow>('users')

  const item = items.rows.find((row) => row.id === id) ?? null
  const canAdjust = session.canAny(['inventory.adjust'])

  /**
   * `created_by` is a user id. The cached `users` collection only arrives for a role that
   * may read it, so the session's own name covers the common case and an unknown id stays
   * «—» rather than a guessed label.
   */
  const actorName = (userId: string | null): string => {
    if (userId === null) {
      return COPY.common.notAvailable
    }
    if (session.user !== null && session.user.id === userId) {
      return session.user.name
    }
    return users.rows.find((user) => user.id === userId)?.name ?? COPY.common.notAvailable
  }

  const columns: Column<MovementRow>[] = [
    { key: 'date', header: COPY.harvest.colDate, cell: (row) => <Bdi>{formatDate(row.occurred_at)}</Bdi> },
    {
      key: 'type',
      header: COPY.harvest.colType,
      cell: (row) => <Chip tone={signedMovement(row) > 0 ? 'success' : 'warning'}>{MOVEMENT_LABELS[row.type]}</Chip>,
    },
    {
      key: 'qty',
      header: COPY.inventory.qty,
      cell: (row) => {
        const signed = signedMovement(row)
        const mark = signed > 0 ? '+' : ''
        // The unit lives on the item; until the item is known the number stands alone.
        return (
          <Bdi className="font-semibold tabular-nums">
            {item === null ? `${mark}${qtyMilliUnits(signed, 2)}` : `${mark}${qtyWithUnit(signed, item.base_unit)}`}
          </Bdi>
        )
      },
    },
    { key: 'actor', header: COPY.inventory.actor, cell: (row) => actorName(row.created_by) },
  ]

  if (!items.loading && item === null) {
    return (
      <div className="flex flex-col gap-4">
        <ScreenTitle>{COPY.inventory.itemProfile}</ScreenTitle>
        <EmptyState title={COPY.inventory.itemUnknown} />
        <Link to="/inventory" className="inline-flex min-h-[var(--size-touch)] items-center font-semibold text-gold-400">
          {COPY.inventory.title}
        </Link>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <ScreenTitle subtitle={snapshot.reachable ? null : COPY.inventory.offline}>
        {item === null ? COPY.inventory.itemProfile : item.name}
      </ScreenTitle>

      {item === null ? null : (
        <Card as="section" className="flex flex-wrap items-center gap-3">
          <Chip tone="neutral">{COPY.inventoryCategories[item.category]}</Chip>
          <span className="text-sm text-ink-2">
            {`${COPY.inventory.safety}: `}
            <Bdi className="font-semibold text-ink tabular-nums">{qtyWithUnit(item.safety_stock_qty, item.base_unit)}</Bdi>
          </span>
          <span className="text-sm text-ink-2">
            {`${COPY.inventory.unit}: `}
            <Bdi className="font-semibold text-ink">{UNIT_LABEL[item.base_unit]}</Bdi>
          </span>
          {session.canAny(['inventory.issue']) ? (
            <Link to={`/inventory/issue?item=${encodeURIComponent(item.id)}`}>
              <Button variant="secondary">{COPY.inventory.quickIssue}</Button>
            </Link>
          ) : null}
        </Card>
      )}

      {item !== null && item.rev !== null && session.canAny(['masterdata.write']) ? <ItemEditCard item={item} /> : null}

      <DataTable
        caption={COPY.inventory.movements}
        columns={columns}
        rows={sortedMovements(movements.rows, id)}
        rowKey={(row) => row.id}
        loading={movements.loading}
        offline={!snapshot.reachable}
        onRetry={() => {
          void runtime.refresh({ collection: 'inventory_movements' })
        }}
        empty={<EmptyState title={COPY.inventory.movementsEmpty} />}
      />

      {canAdjust && item !== null ? (
        <>
          <StockPanel kind="adjust" itemId={item.id} unit={item.base_unit} />
          <StockPanel kind="waste" itemId={item.id} unit={item.base_unit} />
        </>
      ) : null}
    </div>
  )
}

/**
 * One panel for both server actions: the quantity, one chip choice (a direction for a
 * settlement, a cause for a loss) and a reason the route insists on.
 */
function StockPanel({ kind, itemId, unit }: { kind: PanelKind; itemId: string; unit: StockItemRow['base_unit'] }): React.JSX.Element {
  const action = useAction()
  const [qty, setQty] = useState('')
  const [choice, setChoice] = useState<AdjustDirection | WasteCategory>('')
  const [reason, setReason] = useState('')
  const [errors, setErrors] = useState<PanelErrors>({})

  const chips: Array<{ value: AdjustDirection | WasteCategory; label: string }> =
    kind === 'adjust'
      ? [
          { value: 'in', label: COPY.inventory.adjustIn },
          { value: 'out', label: COPY.inventory.adjustOut },
        ]
      : WASTE_CATEGORIES.map((category) => ({ value: category, label: COPY.harvest.wasteReasons[category] }))

  const title = kind === 'adjust' ? COPY.inventory.adjust : COPY.inventory.wasteLog
  const choiceError = errors.direction ?? errors.category ?? null

  const submit = async (): Promise<void> => {
    const direction: AdjustDirection = choice === 'in' || choice === 'out' ? choice : ''
    const category: WasteCategory | '' = WASTE_CATEGORIES.find((candidate) => candidate === choice) ?? ''
    const built =
      kind === 'adjust'
        ? adjustBody({ itemId, qty, direction, reason })
        : wasteBody({ itemId, qty, category, reason })
    setErrors(built.errors)
    if (built.body === null) {
      return
    }
    const movement = await action.run((api) => postInventory(api, kind, built.body), {
      success: kind === 'adjust' ? COPY.inventory.adjustDone : COPY.inventory.wasteDone,
      needsConnection: COPY.inventory.movementsNeedConnection,
      collection: 'inventory_movements',
      guards: GUARDS,
    })
    if (movement === null) {
      return
    }
    setQty('')
    setChoice('')
    setReason('')
    setErrors({})
  }

  return (
    <Card as="section" className="flex flex-col gap-3">
      <SectionTitle>{title}</SectionTitle>
      <NumberField
        id={`${kind}-qty-${itemId}`}
        mode={qtyMode(unit)}
        label={COPY.inventory.qty}
        unit={UNIT_LABEL[unit]}
        required
        value={qty}
        error={errors.qty ?? null}
        onValueChange={setQty}
      />
      <div
        className="flex flex-wrap gap-2"
        role="group"
        aria-label={kind === 'adjust' ? COPY.inventory.direction : COPY.harvest.wasteReason}
      >
        {chips.map((chip) => (
          <Button
            key={chip.value}
            variant={choice === chip.value ? 'primary' : 'secondary'}
            aria-pressed={choice === chip.value}
            onClick={() => {
              setChoice(chip.value)
            }}
          >
            {chip.label}
          </Button>
        ))}
      </div>
      {choiceError === null ? null : (
        <p role="alert" className="text-xs font-semibold text-danger-strong">
          {choiceError}
        </p>
      )}
      <TextField
        id={`${kind}-reason-${itemId}`}
        label={COPY.inventory.reason}
        value={reason}
        required
        maxLength={500}
        error={errors.reason ?? null}
        onValueChange={setReason}
      />
      <Button variant="secondary" block loading={action.busy} onClick={() => void submit()}>
        {title}
      </Button>
    </Card>
  )
}

/**
 * Item edit + delete (masterdata.write, the server's `inventoryItemConfig` key).
 * The same outbox path as the create flows: offline it queues with the row's
 * `rev` as `If-Match`, and the server answers the Arabic error if it refuses.
 */
function ItemEditCard({ item }: { item: StockItemRow }): React.JSX.Element {
  const navigate = useNavigate()
  const snapshot = useSyncSnapshot()
  const writes = useWrite()
  const [open, setOpen] = useState(false)
  const [confirming, setConfirming] = useState(false)

  const [name, setName] = useState(item.name)
  const [category, setCategory] = useState<StockItemRow['category'] | ''>(item.category)
  const [baseUnit, setBaseUnit] = useState<StockItemRow['base_unit'] | ''>(item.base_unit)
  const [safetyQty, setSafetyQty] = useState(qtyMilliUnits(item.safety_stock_qty, 3))
  const [unitCostEgp, setUnitCostEgp] = useState(formatEgp(item.default_unit_cost_piastres))
  const [packSize, setPackSize] = useState(item.pack_size_milli === null ? '' : qtyMilliUnits(item.pack_size_milli, 3))
  const [isActive, setIsActive] = useState(item.is_active)
  const [errors, setErrors] = useState<Partial<Record<'name' | 'category' | 'baseUnit' | 'safetyQty' | 'unitCost' | 'packSize', string>>>({})

  const submit = async (): Promise<void> => {
    const built = itemBody({ name, category, baseUnit, safetyQty, unitCostEgp, packSize, isActive })
    setErrors(built.errors)
    if (built.body === null) {
      return
    }
    const online = snapshot.reachable && navigator.onLine
    const queued = await writes.write(
      { collection: 'inventory_items', op: 'update', docId: item.id, payload: built.body, ifMatch: item.rev ?? null },
      { success: online ? COPY.inventory.itemUpdated : COPY.inventory.itemUpdatedQueued },
    )
    if (!queued) {
      return
    }
    setOpen(false)
  }

  const confirmDelete = async (): Promise<void> => {
    await writes.write(
      { collection: 'inventory_items', op: 'delete', docId: item.id, payload: null, ifMatch: item.rev ?? null },
      { success: COPY.inventory.itemDeleted },
    )
    setConfirming(false)
    navigate('/inventory')
  }

  const dialog = (
    <ConfirmDialog
      open={confirming}
      title={COPY.inventory.deleteItemConfirm}
      body={`${item.name} — ${COPY.inventory.deleteItemHelp}`}
      confirmLabel={COPY.common.delete}
      destructive
      busy={writes.busy}
      onConfirm={() => void confirmDelete()}
      onCancel={() => setConfirming(false)}
    />
  )

  if (!open) {
    return (
      <>
        <div className="flex flex-wrap gap-2">
          <Button variant="ghost" onClick={() => setOpen(true)}>
            {COPY.inventory.editItem}
          </Button>
          <Button variant="secondary" onClick={() => setConfirming(true)}>
            {COPY.common.delete}
          </Button>
        </div>
        {dialog}
      </>
    )
  }

  return (
    <>
      <Card as="section" className="flex flex-col gap-3">
        <SectionTitle>{COPY.inventory.editItem}</SectionTitle>
        <TextField id="item-name" label={COPY.inventory.name} required value={name} error={errors.name ?? null} onValueChange={setName} />
        <Select
          id="item-category"
          label={COPY.inventory.category}
          value={category}
          options={(Object.keys(CATEGORY_LABELS) as StockItemRow['category'][]).map((option) => ({
            value: option,
            label: CATEGORY_LABELS[option],
          }))}
          required
          placeholder={COPY.inventory.errItemCategory}
          error={errors.category ?? null}
          onChange={(value) => setCategory(value as StockItemRow['category'])}
        />
        <Select
          id="item-unit"
          label={COPY.inventory.unit}
          value={baseUnit}
          options={(Object.keys(UNIT_LABEL) as StockItemRow['base_unit'][]).map((option) => ({
            value: option,
            label: UNIT_LABEL[option],
          }))}
          required
          placeholder={COPY.inventory.errItemCategory}
          error={errors.baseUnit ?? null}
          onChange={(value) => setBaseUnit(value as StockItemRow['base_unit'])}
        />
        <NumberField
          id="item-safety"
          mode="weight"
          label={COPY.inventory.safety}
          unit={baseUnit === '' ? undefined : UNIT_LABEL[baseUnit]}
          value={safetyQty}
          error={errors.safetyQty ?? null}
          onValueChange={setSafetyQty}
        />
        <NumberField
          id="item-unit-cost"
          mode="money"
          label={COPY.inventory.unitCost}
          unit={COPY.common.egp}
          value={unitCostEgp}
          error={errors.unitCost ?? null}
          onValueChange={setUnitCostEgp}
        />
        <NumberField
          id="item-pack-size"
          mode="weight"
          label={COPY.inventory.packSize}
          unit={baseUnit === '' ? undefined : UNIT_LABEL[baseUnit]}
          value={packSize}
          error={errors.packSize ?? null}
          onValueChange={setPackSize}
        />
        <div className="flex flex-wrap gap-2" role="group" aria-label={COPY.inventory.active}>
          <Button variant={isActive ? 'primary' : 'secondary'} aria-pressed={isActive} onClick={() => setIsActive(true)}>
            {COPY.inventory.active}
          </Button>
          <Button variant={!isActive ? 'primary' : 'secondary'} aria-pressed={!isActive} onClick={() => setIsActive(false)}>
            {COPY.inventory.inactive}
          </Button>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" block loading={writes.busy} onClick={() => void submit()}>
            {COPY.common.save}
          </Button>
          <Button
            variant="secondary"
            disabled={writes.busy}
            onClick={() => {
              setOpen(false)
              setErrors({})
            }}
          >
            {COPY.common.cancel}
          </Button>
        </div>
      </Card>
      <ConfirmDialog
        open={confirming}
        title={COPY.inventory.deleteItemConfirm}
        body={`${item.name} — ${COPY.inventory.deleteItemHelp}`}
        confirmLabel={COPY.common.delete}
        destructive
        busy={writes.busy}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setConfirming(false)}
      />
    </>
  )
}
