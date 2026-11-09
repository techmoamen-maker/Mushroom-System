import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { History, Plus } from 'lucide-react'
import { COPY } from '@/src/lib/i18n'
import { isoDateToday, moneyPiastres } from '@/src/lib/format'
import { GRADES, PHASE_TO_CHAMBER_STATE, type Grade } from '@/src/lib/data/schema/conventions'
import type { WasteCategory } from '@/src/lib/data/schema/group-cycles'
import type { EmployeeDoc } from '@/src/lib/data/schema/group-farm'
import { dedupeCycles, localRecordId } from '@/src/lib/cycleRules'
import type { ChamberRow, CycleRow } from '@/src/lib/chambers'
import {
  HARVEST_FLUSH_MAX,
  HARVEST_MAX_ROWS,
  buildHarvestPayloads,
  emptyHarvestRow,
  type HarvestRowDraft,
  type HarvestRowErrors,
  type HarvestSheetErrors,
} from '@/src/lib/harvestRules'
import { getRuntime } from '@/src/hooks/runtime'
import { postProductionBulk } from '@/src/hooks/api'
import { useCollection } from '@/src/hooks/useRecords'
import { useSyncSnapshot } from '@/src/hooks/useSyncState'
import { useAction, useWrite } from '@/src/hooks/useWrites'
import { Bdi } from '@/src/components/Bdi'
import { Button } from '@/src/components/primitives/Button'
import { DatePicker } from '@/src/components/primitives/DatePicker'
import { EmptyState } from '@/src/components/primitives/EmptyState'
import { NumberField } from '@/src/components/primitives/NumberField'
import { Select, type Option } from '@/src/components/primitives/Select'
import { Card, ScreenTitle, SectionTitle } from '@/src/components/primitives/Surface'

/**
 * `/harvest` — PLAN §4.9, PRD §11. One sheet, up to 50 weigh-ins.
 *
 * Two write paths, because the server offers two. Online the sheet goes to
 * `POST /production/bulk`, which is atomic and all-or-nothing. Offline each row becomes
 * its own `POST /production` CRUD create in the durable outbox, so the rows queue, show
 * their own pending state and land in order (FE-3, FE-4). Waste is a `waste_logs`
 * document rather than a field, so it always travels through the outbox.
 */

type WorkerRow = EmployeeDoc & { id: string }

interface RowEntry {
  key: string
  draft: HarvestRowDraft
}

const FLUSHES = Array.from({ length: HARVEST_FLUSH_MAX }, (_, index) => index + 1)

const WASTE_CATEGORIES: WasteCategory[] = ['disease', 'mold', 'environmental', 'transport', 'storage', 'other']

interface RowProps {
  index: number
  draft: HarvestRowDraft
  errors: HarvestRowErrors | undefined
  workerOptions: Option[]
  /** The worker's own stored rate, shown so the picker is not blind (PRD §11.3). */
  pieceRate: number | null
  canRemove: boolean
  onPatch: (index: number, patch: Partial<HarvestRowDraft>) => void
  onRemove: (index: number) => void
}

/** Memoized: a 50-row sheet must not re-render every field on each keystroke. */
const HarvestRowCard = memo(function HarvestRowCard({
  index,
  draft,
  errors,
  workerOptions,
  pieceRate,
  canRemove,
  onPatch,
  onRemove,
}: RowProps): React.JSX.Element {
  const label = `${COPY.harvest.rowLabel} ${index + 1}`
  return (
    <Card as="section" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SectionTitle id={`harvest-row-${index}`}>{label}</SectionTitle>
        {canRemove ? (
          <Button variant="ghost" onClick={() => onRemove(index)}>
            {COPY.common.delete}
          </Button>
        ) : null}
      </div>

      <div className="flex flex-wrap gap-2" role="group" aria-label={COPY.harvest.grade}>
        {GRADES.map((grade) => (
          <Button
            key={grade}
            variant={draft.grade === grade ? 'primary' : 'secondary'}
            aria-pressed={draft.grade === grade}
            title={COPY.gradeHints[grade]}
            onClick={() => {
              onPatch(index, { grade })
            }}
          >
            {COPY.grades[grade]}
          </Button>
        ))}
      </div>

      <div className="flex flex-wrap gap-2" role="group" aria-label={COPY.harvest.flush}>
        {FLUSHES.map((flush) => (
          <Button
            key={flush}
            variant={draft.flushNo === flush ? 'primary' : 'secondary'}
            aria-pressed={draft.flushNo === flush}
            aria-label={`${COPY.harvest.flush} ${flush}`}
            onClick={() => {
              onPatch(index, { flushNo: flush })
            }}
          >
            <Bdi>{flush}</Bdi>
          </Button>
        ))}
      </div>

      <NumberField
        id={`harvest-gross-${index}`}
        mode="weight"
        label={COPY.harvest.gross}
        unit={COPY.common.kg}
        hint={COPY.harvest.boxHint}
        required
        value={draft.grossKg}
        error={errors?.grossKg ?? null}
        onValueChange={(value) => {
          onPatch(index, { grossKg: value })
        }}
      />
      <NumberField
        id={`harvest-net-${index}`}
        mode="weight"
        label={COPY.harvest.net}
        unit={COPY.common.kg}
        required
        value={draft.netKg}
        error={errors?.netKg ?? null}
        onValueChange={(value) => {
          onPatch(index, { netKg: value })
        }}
      />

      <Select
        id={`harvest-worker-${index}`}
        label={COPY.harvest.worker}
        value={draft.workerId}
        options={workerOptions}
        required
        placeholder={COPY.harvest.errWorker}
        error={errors?.workerId ?? null}
        onChange={(value) => {
          onPatch(index, { workerId: value })
        }}
      />
      {pieceRate === null ? null : (
        <p className="text-xs text-ink-3">
          {`${COPY.harvest.wage} `}
          <Bdi>{`${moneyPiastres(pieceRate)} ${COPY.common.perKg}`}</Bdi>
        </p>
      )}

      <Button
        variant={draft.wasteOn ? 'primary' : 'secondary'}
        aria-pressed={draft.wasteOn}
        onClick={() => {
          onPatch(index, { wasteOn: !draft.wasteOn })
        }}
      >
        {COPY.harvest.logWaste}
      </Button>

      {draft.wasteOn ? (
        <div className="flex flex-col gap-3">
          <NumberField
            id={`harvest-waste-${index}`}
            mode="weight"
            label={COPY.harvest.waste}
            unit={COPY.common.kg}
            required
            value={draft.wasteKg}
            error={errors?.wasteKg ?? null}
            onValueChange={(value) => {
              onPatch(index, { wasteKg: value })
            }}
          />
          <div className="flex flex-wrap gap-2" role="group" aria-label={COPY.harvest.wasteReason}>
            {WASTE_CATEGORIES.map((category) => (
              <Button
                key={category}
                variant={draft.wasteCategory === category ? 'primary' : 'secondary'}
                aria-pressed={draft.wasteCategory === category}
                onClick={() => {
                  onPatch(index, { wasteCategory: category })
                }}
              >
                {COPY.harvest.wasteReasons[category]}
              </Button>
            ))}
          </div>
          {errors?.wasteCategory === undefined ? null : (
            <p role="alert" className="text-xs font-semibold text-danger-strong">
              {errors.wasteCategory}
            </p>
          )}
        </div>
      ) : null}
    </Card>
  )
})

export function HarvestScreen(): React.JSX.Element {
  const runtime = getRuntime()
  const snapshot = useSyncSnapshot()
  const writes = useWrite()
  const action = useAction()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const batch = params.get('batch')

  const cycles = useCollection<CycleRow>('cycles')
  const chambers = useCollection<ChamberRow>('greenhouses')
  const workers = useCollection<WorkerRow>('employees')

  const [date, setDate] = useState(isoDateToday)
  const [cycleId, setCycleId] = useState('')
  const [rows, setRows] = useState<RowEntry[]>(() => [{ key: 'row-0', draft: emptyHarvestRow() }])
  const [sheetErrors, setSheetErrors] = useState<HarvestSheetErrors>({})
  const [rowErrors, setRowErrors] = useState<Array<HarvestRowErrors | undefined>>([])
  const keyCount = useRef(1)

  /** Only a cycle that is picking has something to log (PLAN §4.9 empty state). */
  const pickable = useMemo(
    () =>
      dedupeCycles(cycles.rows)
        .filter((cycle) => cycle.status === 'active' && PHASE_TO_CHAMBER_STATE[cycle.current_phase] === 'cropping')
        .sort((left, right) => {
          const a = left.batch_id ?? left.id
          const b = right.batch_id ?? right.id
          return a < b ? -1 : a > b ? 1 : 0
        }),
    [cycles.rows],
  )

  /** A batch id is a Latin run with hyphens, so the picker is chips, not a `<select>` (FE-2). */
  const cycleChips = pickable.map((cycle) => {
    const code = chambers.rows.find((chamber) => chamber.id === cycle.greenhouse_id)?.code ?? null
    return { id: cycle.id, label: `${cycle.batch_id ?? cycle.cycle_number}${code === null ? '' : ` — ${code}`}` }
  })

  const workerOptions: Option[] = useMemo(
    () => workers.rows.filter((worker) => worker.is_active).map((worker) => ({ value: worker.id, label: worker.name })),
    [workers.rows],
  )

  /** A `?batch=` deep link (the QR route in F7) picks the cycle once the cache loads. */
  useEffect(() => {
    if (batch === null || cycleId !== '') {
      return
    }
    const match = pickable.find((cycle) => cycle.batch_id === batch)
    if (match !== undefined) {
      setCycleId(match.id)
    }
  }, [batch, cycleId, pickable])

  const picked = pickable.find((cycle) => cycle.id === cycleId) ?? null

  const patch = (index: number, changes: Partial<HarvestRowDraft>): void => {
    setRows((current) => current.map((entry, position) => (position === index ? { ...entry, draft: { ...entry.draft, ...changes } } : entry)))
  }

  const addRow = (): void => {
    setRows((current) => {
      if (current.length >= HARVEST_MAX_ROWS) {
        return current
      }
      const last = current[current.length - 1]
      const next = keyCount.current
      keyCount.current += 1
      return [...current, { key: `row-${next}`, draft: emptyHarvestRow(last?.draft.flushNo ?? 1) }]
    })
  }

  const removeRow = (index: number): void => {
    setRows((current) => current.filter((_, position) => position !== index))
  }

  const pickCycle = (id: string): void => {
    setCycleId(id)
    const cycle = pickable.find((candidate) => candidate.id === id)
    if (cycle === undefined) {
      return
    }
    setRows((current) => current.map((entry) => ({ ...entry, draft: { ...entry.draft, flushNo: cycle.active_flush ?? 1 } })))
  }

  /** Sequential, so the outbox keeps the row order the farmer typed. */
  const queue = async (collection: 'production' | 'waste_logs', payloads: Array<Record<string, unknown>>): Promise<boolean> => {
    for (const payload of payloads) {
      if (!(await writes.write({ collection, op: 'create', docId: localRecordId(), payload }))) {
        return false
      }
    }
    return true
  }

  const submit = async (): Promise<void> => {
    if (picked === null) {
      setSheetErrors({ cycleId: COPY.harvest.pickCycle })
      setRowErrors([])
      return
    }
    const drafts = rows.map((entry) => entry.draft)
    const built = buildHarvestPayloads(drafts, {
      cycleId: picked.id,
      chamberId: picked.greenhouse_id,
      harvestDate: date,
      nowIso: () => new Date().toISOString(),
    })
    setSheetErrors(built.errors)
    setRowErrors(built.rowErrors)
    if (!built.ok) {
      return
    }

    const online = snapshot.reachable && navigator.onLine
    if (online) {
      const created = await action.run((api) => postProductionBulk(api, built.rows), {
        needsConnection: COPY.harvest.offlineSaved,
        collection: 'production',
      })
      if (created === null) {
        return
      }
    } else if (!(await queue('production', built.rows))) {
      return
    }

    if (built.waste.length > 0 && !(await queue('waste_logs', built.waste))) {
      return
    }

    runtime.toast('success', online ? COPY.harvest.saved : COPY.harvest.offlineSaved)
    setRows([{ key: 'row-0', draft: emptyHarvestRow(picked.active_flush ?? 1) }])
    setRowErrors([])
    setSheetErrors({})
  }

  const busy = writes.busy || action.busy
  const remaining = HARVEST_MAX_ROWS - rows.length

  if (!cycles.loading && pickable.length === 0) {
    return (
      <div className="flex flex-col gap-4">
        <ScreenTitle subtitle={snapshot.reachable ? null : COPY.states.offlineBanner}>
          {COPY.harvest.title}
        </ScreenTitle>
        <EmptyState title={COPY.harvest.noCropping} />
        <Link
          to="/harvest/history"
          className="inline-flex min-h-[var(--size-touch)] items-center font-semibold text-gold-400"
        >
          {COPY.harvest.history}
        </Link>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <ScreenTitle subtitle={snapshot.reachable ? null : COPY.harvest.offlineSaved}>{COPY.harvest.title}</ScreenTitle>
        <Link
          to="/harvest/history"
          className="inline-flex min-h-[var(--size-touch)] items-center gap-2 font-semibold text-gold-400"
        >
          <History size={18} aria-hidden="true" />
          {COPY.harvest.history}
        </Link>
      </div>

      <Card as="section" className="flex flex-col gap-3">
        <p className="text-sm font-semibold text-ink">{COPY.harvest.cycle}</p>
        <div className="flex flex-wrap gap-2" role="group" aria-label={COPY.harvest.cycle}>
          {cycleChips.map((chip) => (
            <Button
              key={chip.id}
              variant={cycleId === chip.id ? 'primary' : 'secondary'}
              aria-pressed={cycleId === chip.id}
              onClick={() => {
                pickCycle(chip.id)
              }}
            >
              <Bdi>{chip.label}</Bdi>
            </Button>
          ))}
        </div>
        {sheetErrors.cycleId === undefined ? null : (
          <p role="alert" className="text-xs font-semibold text-danger-strong">
            {sheetErrors.cycleId}
          </p>
        )}
        <DatePicker
          id="harvest-date"
          label={COPY.harvest.date}
          value={date}
          required
          onValueChange={(iso) => {
            setDate(iso)
          }}
        />
      </Card>

      {sheetErrors.rows === undefined ? null : (
        <p role="alert" className="text-sm font-semibold text-danger-strong">
          {sheetErrors.rows}
        </p>
      )}

      <div className="flex flex-col gap-3">
        {rows.map((entry, index) => {
          const worker = workers.rows.find((candidate) => candidate.id === entry.draft.workerId) ?? null
          return (
            <HarvestRowCard
              key={entry.key}
              index={index}
              draft={entry.draft}
              errors={rowErrors[index]}
              workerOptions={workerOptions}
              pieceRate={worker !== null && worker.wage_type === 'piece' ? worker.rate_piastres : null}
              canRemove={rows.length > 1}
              onPatch={patch}
              onRemove={removeRow}
            />
          )
        })}
      </div>

      <Button
        variant="secondary"
        block
        className="border border-dashed border-line"
        disabled={remaining <= 0}
        icon={<Plus size={18} aria-hidden="true" />}
        aria-label={`${COPY.harvest.addRowAria} — ${COPY.harvest.rowsLeft} ${remaining}`}
        onClick={addRow}
      >
        {COPY.harvest.addRow}
      </Button>

      <p role="status" aria-live="polite" className="text-sm text-ink-2">
        {`${COPY.harvest.rowsWritten}: `}
        <Bdi>{rows.length}</Bdi>
      </p>

      <div className="flex flex-wrap gap-2">
        <Button variant="primary" block loading={busy} onClick={() => void submit()}>
          {COPY.harvest.submit}
        </Button>
        <Button variant="secondary" disabled={busy} onClick={() => navigate('/harvest/history')}>
          {COPY.common.cancel}
        </Button>
      </div>
    </div>
  )
}
