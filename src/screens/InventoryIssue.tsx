import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { COPY } from '@/src/lib/i18n'
import { qtyWithUnit } from '@/src/lib/format'
import { dedupeCycles } from '@/src/lib/cycleRules'
import type { ChamberRow, CycleRow } from '@/src/lib/chambers'
import { UNIT_LABEL, issueBody, qtyMode, type StockItemRow } from '@/src/lib/inventoryModel'
import { postInventory } from '@/src/hooks/api'
import { useCollection } from '@/src/hooks/useRecords'
import { useSyncSnapshot } from '@/src/hooks/useSyncState'
import { useAction } from '@/src/hooks/useWrites'
import { Bdi } from '@/src/components/Bdi'
import { Button } from '@/src/components/primitives/Button'
import { EmptyState } from '@/src/components/primitives/EmptyState'
import { NumberField } from '@/src/components/primitives/NumberField'
import { Select, type Option } from '@/src/components/primitives/Select'
import { Card, ScreenTitle } from '@/src/components/primitives/Surface'

/**
 * `/inventory/issue` — PLAN §4.12. A stock movement is an action, not a document:
 * `inventoryMovementConfig` sets `create: null`, so the outbox cannot carry it and this
 * screen refuses offline with the real reason rather than pretending the shelf moved.
 * The balance guards (`STOCK_INSUFFICIENT`, `SAFETY_STOCK_BLOCKED`) are the server's —
 * nothing here re-implements them (FE-5).
 *
 * §4.12's «صوبة / مصاريف» toggle has no field to travel in: `POST /inventory/issue` takes
 * `item_id`, `cycle_id`, `qty_milli` and nothing else (see `src/lib/inventoryModel.ts`),
 * so the destination is the cycle and it is picked with the chambers-and-cycles chips
 * §6.1 lists — chips, not a select, because a batch id must sit inside `<bdi>` (FE-2).
 */

const GUARDS: Record<string, string> = {
  STOCK_INSUFFICIENT: COPY.inventory.stockInsufficient,
  SAFETY_STOCK_BLOCKED: COPY.inventory.safetyBlocked,
  CYCLE_CLOSED: COPY.inventory.cycleClosed,
}

type IssueErrors = { itemId?: string; qty?: string; cycleId?: string }

export function InventoryIssueScreen(): React.JSX.Element {
  const snapshot = useSyncSnapshot()
  const action = useAction()
  const navigate = useNavigate()
  const [params] = useSearchParams()

  const items = useCollection<StockItemRow>('inventory_items')
  const cycles = useCollection<CycleRow>('cycles')
  const chambers = useCollection<ChamberRow>('greenhouses')

  const [itemId, setItemId] = useState('')
  const [qty, setQty] = useState('')
  const [cycleId, setCycleId] = useState('')
  const [errors, setErrors] = useState<IssueErrors>({})

  const picked = items.rows.find((item) => item.id === itemId) ?? null

  /** A «صرف سريع» link from the list arrives as `?item=`; it only fills an empty field. */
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

  const destinations = dedupeCycles(cycles.rows).filter((cycle) => cycle.status === 'active')

  const submit = async (): Promise<void> => {
    const built = issueBody({ itemId, qty, cycleId })
    setErrors(built.errors)
    if (built.body === null) {
      return
    }
    const movement = await action.run((api) => postInventory(api, 'issue', built.body), {
      success: COPY.inventory.issueDone,
      needsConnection: COPY.inventory.movementsNeedConnection,
      collection: 'inventory_movements',
      guards: GUARDS,
    })
    if (movement === null) {
      return
    }
    navigate(`/inventory/item/${encodeURIComponent(itemId)}`)
  }

  if (!items.loading && items.rows.length === 0) {
    return (
      <div className="flex flex-col gap-4">
        <ScreenTitle>{COPY.inventory.issue}</ScreenTitle>
        <EmptyState title={COPY.inventory.empty} />
        <Link to="/inventory" className="inline-flex min-h-[var(--size-touch)] items-center font-semibold text-gold-400">
          {COPY.inventory.title}
        </Link>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <ScreenTitle subtitle={snapshot.reachable ? null : COPY.inventory.movementsNeedConnection}>
        {COPY.inventory.issue}
      </ScreenTitle>

      <Card as="section" className="flex flex-col gap-3">
        <Select
          id="issue-item"
          label={COPY.inventory.name}
          value={itemId}
          options={itemOptions}
          required
          placeholder={COPY.inventory.pickItem}
          error={errors.itemId ?? null}
          onChange={(value) => {
            setItemId(value)
            setQty('')
          }}
        />

        {picked === null ? null : (
          <p className="text-sm text-ink-2">
            {`${COPY.inventory.safety}: `}
            <Bdi className="font-semibold text-ink tabular-nums">
              {qtyWithUnit(picked.safety_stock_qty, picked.base_unit)}
            </Bdi>
          </p>
        )}

        {picked === null ? null : (
          <NumberField
            id="issue-qty"
            mode={qtyMode(picked.base_unit)}
            label={COPY.inventory.qty}
            unit={UNIT_LABEL[picked.base_unit]}
            required
            value={qty}
            error={errors.qty ?? null}
            onValueChange={setQty}
          />
        )}

        {destinations.length <= 8 ? (
          <div className="flex flex-wrap gap-2" role="group" aria-label={COPY.inventory.destination}>
            {destinations.length === 0 ? (
              <p role="status" className="text-sm text-ink-3">
                {COPY.cycle.empty}
              </p>
            ) : null}
            {destinations.map((cycle) => {
              const code = chambers.rows.find((chamber) => chamber.id === cycle.greenhouse_id)?.code ?? null
              return (
                <Button
                  key={cycle.id}
                  variant={cycleId === cycle.id ? 'primary' : 'secondary'}
                  aria-pressed={cycleId === cycle.id}
                  onClick={() => {
                    setCycleId(cycle.id)
                  }}
                >
                  <Bdi>{`${cycle.batch_id ?? cycle.cycle_number}${code === null ? '' : ` — ${code}`}`}</Bdi>
                </Button>
              )
            })}
          </div>
        ) : (
          <div role="group" aria-label={COPY.inventory.destination}>
            <Select
              id="issue-destination"
              label={COPY.inventory.destination}
              value={cycleId}
              options={destinations.map((cycle) => {
                const code = chambers.rows.find((chamber) => chamber.id === cycle.greenhouse_id)?.code ?? null
                return {
                  value: cycle.id,
                  label: `${cycle.batch_id ?? cycle.cycle_number}${code === null ? '' : ` — ${code}`}`,
                }
              })}
              placeholder={COPY.sales.pickCycle}
              error={errors.cycleId ?? null}
              onChange={(value) => {
                setCycleId(value)
              }}
            />
          </div>
        )}
        {errors.cycleId === undefined ? null : (
          <p role="alert" className="text-xs font-semibold text-danger-strong">
            {errors.cycleId}
          </p>
        )}
      </Card>

      <div className="flex flex-wrap gap-2">
        <Button variant="primary" block loading={action.busy} onClick={() => void submit()}>
          {COPY.inventory.issue}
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
