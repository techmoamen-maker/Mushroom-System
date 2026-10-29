import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { COPY } from '@/src/lib/i18n'
import { formatEgp } from '@/src/lib/money'
import { qtyMode, UNIT_LABEL, receiveBody, type StockItemRow } from '@/src/lib/inventoryModel'
import type { SupplierDoc } from '@/src/lib/data/schema/group-farm'
import { postInventory } from '@/src/hooks/api'
import { useCollection } from '@/src/hooks/useRecords'
import { useSyncSnapshot } from '@/src/hooks/useSyncState'
import { useAction } from '@/src/hooks/useWrites'
import { Button } from '@/src/components/primitives/Button'
import { EmptyState } from '@/src/components/primitives/EmptyState'
import { NumberField } from '@/src/components/primitives/NumberField'
import { Select, type Option } from '@/src/components/primitives/Select'
import { Card, ScreenTitle } from '@/src/components/primitives/Surface'

/**
 * `/inventory/receive` — PLAN §4.13. Like the issue screen, a movement is the server's
 * to record, so offline is a refusal rather than a queued row.
 *
 * The unit cost starts from the item's own stored `default_unit_cost_piastres` (a preset,
 * §6.1) — the server's weighted-average cost stays its business and the farmer edits the
 * figure when the invoice says otherwise.
 */

type SupplierRow = SupplierDoc & { id: string }

type ReceiveErrors = { itemId?: string; qty?: string; unitCost?: string }

export function InventoryReceiveScreen(): React.JSX.Element {
  const snapshot = useSyncSnapshot()
  const action = useAction()
  const navigate = useNavigate()
  const [params] = useSearchParams()

  const items = useCollection<StockItemRow>('inventory_items')
  const suppliers = useCollection<SupplierRow>('suppliers')

  const [itemId, setItemId] = useState('')
  const [qty, setQty] = useState('')
  const [unitCost, setUnitCost] = useState('')
  const [supplierId, setSupplierId] = useState('')
  const [errors, setErrors] = useState<ReceiveErrors>({})

  const picked = items.rows.find((item) => item.id === itemId) ?? null

  const requested = params.get('item')
  useEffect(() => {
    if (requested !== null && requested !== itemId) {
      setItemId(requested)
    }
  }, [itemId, requested])

  const itemOptions: Option[] = items.rows.map((item) => ({
    value: item.id,
    label: item.name,
    hint: `${COPY.inventoryCategories[item.category]} · ${UNIT_LABEL[item.base_unit]}`,
  }))

  const supplierOptions: Option[] = suppliers.rows
    .filter((supplier) => supplier.is_active)
    .map((supplier) => ({ value: supplier.id, label: supplier.name }))

  const submit = async (): Promise<void> => {
    const built = receiveBody({ itemId, qty, unitCostEgp: unitCost, supplierId })
    setErrors(built.errors)
    if (built.body === null) {
      return
    }
    const movement = await action.run((api) => postInventory(api, 'receive', built.body), {
      needsConnection: COPY.inventory.movementsNeedConnection,
      collection: 'inventory_movements',
      success: COPY.inventory.receiveDone,
    })
    if (movement === null) {
      return
    }
    navigate(`/inventory/item/${encodeURIComponent(itemId)}`)
  }

  if (!items.loading && items.rows.length === 0) {
    return (
      <div className="flex flex-col gap-4">
        <ScreenTitle>{COPY.inventory.receive}</ScreenTitle>
        <EmptyState title={COPY.inventory.empty} />
        <Link to="/inventory" className="inline-flex min-h-[var(--size-touch)] items-center font-semibold text-brand-700">
          {COPY.inventory.title}
        </Link>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <ScreenTitle subtitle={snapshot.reachable ? null : COPY.inventory.movementsNeedConnection}>
        {COPY.inventory.receive}
      </ScreenTitle>

      <Card as="section" className="flex flex-col gap-3">
        <Select
          id="receive-item"
          label={COPY.inventory.name}
          value={itemId}
          options={itemOptions}
          required
          placeholder={COPY.inventory.pickItem}
          error={errors.itemId ?? null}
          onChange={(value) => {
            setItemId(value)
            setQty('')
            const item = items.rows.find((candidate) => candidate.id === value) ?? null
            setUnitCost(item === null ? '' : formatEgp(item.default_unit_cost_piastres))
          }}
        />

        {picked === null ? null : (
          <NumberField
            id="receive-qty"
            mode={qtyMode(picked.base_unit)}
            label={COPY.inventory.qty}
            unit={UNIT_LABEL[picked.base_unit]}
            required
            value={qty}
            error={errors.qty ?? null}
            onValueChange={setQty}
          />
        )}

        <NumberField
          id="receive-cost"
          mode="money"
          label={COPY.inventory.unitCost}
          unit={COPY.common.egp}
          required
          value={unitCost}
          error={errors.unitCost ?? null}
          onValueChange={setUnitCost}
        />

        <Select
          id="receive-supplier"
          label={COPY.inventory.supplier}
          value={supplierId}
          options={supplierOptions}
          placeholder={COPY.common.none}
          hint={COPY.common.optional}
          onChange={setSupplierId}
        />
      </Card>

      <div className="flex flex-wrap gap-2">
        <Button variant="primary" block loading={action.busy} onClick={() => void submit()}>
          {COPY.inventory.receive}
        </Button>
        <Link to="/inventory">
          <Button variant="secondary" disabled={action.busy}>
            {COPY.common.cancel}
          </Button>
        </Link>
      </div>
    </div>
  )
}
