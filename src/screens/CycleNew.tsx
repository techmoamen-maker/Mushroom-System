import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { COPY } from '@/src/lib/i18n'
import { isoDateToday, squareMetresFromCm2 } from '@/src/lib/format'
import { activeCycleByChamber, chamberBoard, type ChamberRow, type CycleRow } from '@/src/lib/chambers'
import {
  dedupeCycles,
  localRecordId,
  optimisticCycle,
  validateCycleSetup,
  type CycleSetupDraft,
  type CycleSetupErrors,
} from '@/src/lib/cycleRules'
import type { VarietyDoc } from '@/src/lib/data/schema/group-farm'
import { upsertRecords } from '@/src/lib/data/db'
import { getRuntime } from '@/src/hooks/runtime'
import { useCollection } from '@/src/hooks/useRecords'
import { useSyncSnapshot } from '@/src/hooks/useSyncState'
import { useWrite } from '@/src/hooks/useWrites'
import { Bdi } from '@/src/components/Bdi'
import { Button } from '@/src/components/primitives/Button'
import { DatePicker } from '@/src/components/primitives/DatePicker'
import { EmptyState } from '@/src/components/primitives/EmptyState'
import { NumberField } from '@/src/components/primitives/NumberField'
import { Select, type Option } from '@/src/components/primitives/Select'
import { TextField } from '@/src/components/primitives/TextField'
import { Card, ScreenTitle } from '@/src/components/primitives/Surface'

/**
 * `/cycles/new` — PLAN §4.6. The write is the durable outbox path: offline it stays
 * on the device and the row shows its own pending state (§3.4).
 *
 * The server's setup body has no area or notes field, so the chamber's shelf area is
 * shown as read-only information instead of a second input that would be rejected.
 */
/** PLAN §4.6 defaults the spawn date to today so the common case is one tap. */
function emptyDraft(): CycleSetupDraft {
  return {
    cycleNumber: '',
    greenhouseId: '',
    varietyId: '',
    startDate: isoDateToday(),
    setupMode: 'new',
    compostKg: '',
    dryKg: '',
    investment: '',
  }
}

const MODES: Option[] = [
  { value: 'new', label: COPY.cycle.modeNew },
  { value: 'migrated', label: COPY.cycle.modeMigrated },
]

export function CycleNewScreen(): React.JSX.Element {
  const runtime = getRuntime()
  const snapshot = useSyncSnapshot()
  const controller = useWrite()
  const navigate = useNavigate()
  const [draft, setDraft] = useState<CycleSetupDraft>(emptyDraft)
  const [errors, setErrors] = useState<CycleSetupErrors>({})

  const chambers = useCollection<ChamberRow>('greenhouses')
  const cycles = useCollection<CycleRow>('cycles')
  const varieties = useCollection<VarietyDoc & { id: string }>('varieties')

  const board = chamberBoard(chambers.rows, dedupeCycles(cycles.rows))
  const busy = activeCycleByChamber(dedupeCycles(cycles.rows))
  const picked = board.find((item) => item.chamber.id === draft.greenhouseId) ?? null

  const chamberOptions: Option[] = board.map((item) => ({
    value: item.chamber.id,
    label: `${item.chamber.code} — ${item.chamber.name}`,
    hint: busy.has(item.chamber.id) ? COPY.chamber.chamberNotFree : undefined,
    disabled: busy.has(item.chamber.id),
  }))

  const varietyOptions: Option[] = varieties.rows.map((variety) => ({
    value: variety.id,
    label: variety.code === null ? variety.name : `${variety.name} — ${variety.code}`,
  }))

  const setField = <K extends keyof CycleSetupDraft>(key: K, value: CycleSetupDraft[K]): void => {
    setDraft((current) => ({ ...current, [key]: value }))
  }

  const submit = async (): Promise<void> => {
    const result = validateCycleSetup(draft)
    if (result.payload === null) {
      setErrors(result.errors)
      return
    }
    const id = localRecordId()
    const queued = await controller.write(
      { collection: 'cycles', op: 'create', docId: id, payload: result.payload },
      { success: snapshot.reachable ? COPY.cycle.created : COPY.states.offlineQueued },
    )
    if (!queued) {
      return
    }
    await upsertRecords(runtime.db, 'cycles', [optimisticCycle(id, result.payload)])
    navigate(`/cycles/${encodeURIComponent(id)}`)
  }

  if (!chambers.loading && !varieties.loading && (board.length === 0 || varietyOptions.length === 0)) {
    return (
      <div className="flex flex-col gap-4">
        <ScreenTitle>{COPY.cycle.newTitle}</ScreenTitle>
        <EmptyState title={COPY.cycle.needSetup} helper={COPY.chamber.empty} />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <ScreenTitle subtitle={snapshot.reachable ? null : COPY.states.offlineQueued}>
        {COPY.cycle.newTitle}
      </ScreenTitle>

      <Card as="section" className="flex flex-col gap-3">
        <TextField
          id="cycle-number"
          label={COPY.cycle.number}
          value={draft.cycleNumber}
          required
          maxLength={120}
          error={errors.cycleNumber ?? null}
          onValueChange={(value) => {
            setField('cycleNumber', value)
          }}
        />
        <Select
          id="cycle-chamber"
          label={COPY.cycle.chamber}
          value={draft.greenhouseId}
          options={chamberOptions}
          required
          error={errors.greenhouseId ?? null}
          placeholder={COPY.cycle.errChamber}
          onChange={(value) => {
            setField('greenhouseId', value)
          }}
        />
        {picked === null ? null : (
          <p className="text-xs text-ink-3">
            {`${COPY.chamber.area} `}
            <Bdi>{squareMetresFromCm2(picked.chamber.shelf_area_cm2)}</Bdi>
          </p>
        )}
        <Select
          id="cycle-variety"
          label={COPY.cycle.variety}
          value={draft.varietyId}
          options={varietyOptions}
          required
          error={errors.varietyId ?? null}
          placeholder={COPY.cycle.errVariety}
          onChange={(value) => {
            setField('varietyId', value)
          }}
        />
        <DatePicker
          id="cycle-start"
          label={COPY.cycle.spawnDate}
          value={draft.startDate}
          required
          error={errors.startDate ?? null}
          onValueChange={(iso) => {
            setField('startDate', iso)
          }}
        />
        <Select
          id="cycle-mode"
          label={COPY.cycle.setupMode}
          value={draft.setupMode}
          options={MODES}
          onChange={(value) => {
            setField('setupMode', value === 'migrated' ? 'migrated' : 'new')
          }}
        />
        <NumberField
          id="cycle-compost"
          label={COPY.cycle.compostWeight}
          mode="weight"
          unit={COPY.common.kg}
          value={draft.compostKg}
          required
          error={errors.compostKg ?? null}
          onValueChange={(value) => {
            setField('compostKg', value)
          }}
        />
        <NumberField
          id="cycle-dry"
          label={COPY.cycle.dryWeight}
          mode="weight"
          unit={COPY.common.kg}
          hint={COPY.common.optional}
          value={draft.dryKg}
          error={errors.dryKg ?? null}
          onValueChange={(value) => {
            setField('dryKg', value)
          }}
        />
        <NumberField
          id="cycle-investment"
          label={COPY.cycle.investment}
          mode="money"
          hint={COPY.common.optional}
          value={draft.investment}
          error={errors.investment ?? null}
          onValueChange={(value) => {
            setField('investment', value)
          }}
        />
      </Card>

      <div className="flex flex-wrap gap-2">
        <Button variant="primary" block loading={controller.busy} onClick={() => void submit()}>
          {COPY.common.save}
        </Button>
        <Button variant="secondary" onClick={() => navigate('/cycles')}>
          {COPY.common.cancel}
        </Button>
      </div>
    </div>
  )
}
