import { useState } from 'react'
import { Link } from 'react-router-dom'
import { COPY } from '@/src/lib/i18n'
import { CHAMBER_STATES } from '@/src/lib/data/schema/conventions'
import { squareMetresFromCm2 } from '@/src/lib/format'
import { chamberBoard, type ChamberRow } from '@/src/lib/chambers'
import {
  dedupeGreenhouses,
  duplicateCode,
  greenhouseBody,
  isLocalId,
  type GreenhouseDraft,
  type GreenhouseFieldError,
} from '@/src/lib/greenhouseModel'
import { localRecordId } from '@/src/lib/cycleRules'
import { useCollection, usePendingDocIds } from '@/src/hooks/useRecords'
import { useSyncSnapshot } from '@/src/hooks/useSyncState'
import { useSession } from '@/src/hooks/useSession'
import { useWrite } from '@/src/hooks/useWrites'
import { getRuntime } from '@/src/hooks/runtime'
import { Bdi } from '@/src/components/Bdi'
import { Button } from '@/src/components/primitives/Button'
import { ConfirmDialog } from '@/src/components/primitives/ConfirmDialog'
import { DataTable, type Column } from '@/src/components/primitives/DataTable'
import { EmptyState } from '@/src/components/primitives/EmptyState'
import { NumberField } from '@/src/components/primitives/NumberField'
import { Select } from '@/src/components/primitives/Select'
import { TextField } from '@/src/components/primitives/TextField'
import { Card, ScreenTitle, SectionTitle } from '@/src/components/primitives/Surface'

const EMPTY_DRAFT: GreenhouseDraft = {
  code: '',
  name: '',
  isOwned: true,
  shelfAreaM2: '',
  statusOverride: '',
}

export function GreenhousesScreen(): React.JSX.Element {
  const runtime = getRuntime()
  const snapshot = useSyncSnapshot()
  const session = useSession()
  const writes = useWrite()
  const greenhouses = useCollection<ChamberRow>('greenhouses')
  const pending = usePendingDocIds('greenhouses')

  const [code, setCode] = useState(EMPTY_DRAFT.code)
  const [name, setName] = useState(EMPTY_DRAFT.name)
  const [isOwned, setIsOwned] = useState(EMPTY_DRAFT.isOwned)
  const [shelfAreaM2, setShelfAreaM2] = useState(EMPTY_DRAFT.shelfAreaM2)
  const [statusOverride, setStatusOverride] = useState(EMPTY_DRAFT.statusOverride)
  const [errors, setErrors] = useState<Partial<Record<GreenhouseFieldError, string>>>({})
  const [showForm, setShowForm] = useState(false)
  const [editing, setEditing] = useState<ChamberRow | null>(null)
  const [deleting, setDeleting] = useState<ChamberRow | null>(null)

  const rows = dedupeGreenhouses(greenhouses.rows)
  const canWrite = session.canAny(['masterdata.write'])
  const warned = showForm && duplicateCode(rows, code, editing?.id ?? null)

  const columns: Column<ChamberRow>[] = [
    {
      key: 'code',
      header: COPY.chamber.code,
      cell: (row) => <Bdi className="font-bold text-gold-400">{row.code}</Bdi>,
    },
    {
      key: 'name',
      header: COPY.chamber.name,
      cell: (row) => <span className="font-semibold">{row.name}</span>,
    },
    {
      key: 'owned',
      header: COPY.chamber.owned,
      cell: (row) => <span>{row.is_owned ? COPY.chamber.owned : COPY.common.notAvailable}</span>,
    },
    {
      key: 'area',
      header: COPY.chamber.area,
      align: 'end',
      cell: (row) => <Bdi className="tabular-nums">{squareMetresFromCm2(row.shelf_area_cm2)}</Bdi>,
    },
    {
      key: 'status',
      header: COPY.chamber.status,
      cell: (row) => (
        <span>{row.status_override === null ? COPY.chamber.noStatusOverride : COPY.chamberStates[row.status_override as keyof typeof COPY.chamberStates]}</span>
      ),
    },
    {
      key: 'actions',
      header: COPY.chamber.editGreenhouse,
      cell: (row) =>
        !canWrite ? (
          <span className="text-xs text-ink-3">{COPY.common.notAvailable}</span>
        ) : isLocalId(row.id) ? (
          <span className="text-xs text-ink-3">{COPY.sync.pendingCount}</span>
        ) : (
          <span className="flex flex-wrap gap-2">
            <Button variant="ghost" onClick={() => startEdit(row)}>
              {COPY.chamber.editGreenhouse}
            </Button>
            <Button variant="secondary" onClick={() => setDeleting(row)}>
              {COPY.common.delete}
            </Button>
          </span>
        ),
    },
  ]

  function startEdit(row: ChamberRow): void {
    setEditing(row)
    setCode(row.code)
    setName(row.name)
    setIsOwned(row.is_owned)
    setShelfAreaM2(row.shelf_area_cm2 === null ? '' : String(Math.round(row.shelf_area_cm2 / 10000)))
    setStatusOverride(row.status_override ?? '')
    setErrors({})
    setShowForm(true)
  }

  function resetForm(): void {
    setCode(EMPTY_DRAFT.code)
    setName(EMPTY_DRAFT.name)
    setIsOwned(EMPTY_DRAFT.isOwned)
    setShelfAreaM2(EMPTY_DRAFT.shelfAreaM2)
    setStatusOverride(EMPTY_DRAFT.statusOverride)
    setErrors({})
    setEditing(null)
  }

  const confirmDelete = async (): Promise<void> => {
    if (deleting === null) {
      return
    }
    await writes.write(
      { collection: 'greenhouses', op: 'delete', docId: deleting.id, payload: null, ifMatch: deleting.rev ?? null },
      { success: COPY.chamber.greenhouseDeleted },
    )
    setDeleting(null)
  }

  const submit = async (): Promise<void> => {
    const draft: GreenhouseDraft = { code, name, isOwned, shelfAreaM2, statusOverride }
    const built = greenhouseBody(draft)
    setErrors(built.errors)
    const rawBody = built.body
    if (rawBody === null) {
      return
    }
    const body = rawBody
    const online = snapshot.reachable && navigator.onLine
    const queued = await writes.write(
      editing === null
        ? { collection: 'greenhouses', op: 'create', docId: localRecordId(), payload: body }
        : { collection: 'greenhouses', op: 'update', docId: editing.id, payload: body, ifMatch: editing.rev ?? null },
      {
        success:
          editing === null
            ? online
              ? COPY.chamber.greenhouseSaved
              : COPY.chamber.greenhouseQueued
            : online
              ? COPY.chamber.greenhouseUpdated
              : COPY.chamber.greenhouseUpdatedQueued,
      },
    )
    if (!queued) {
      return
    }
    resetForm()
    setShowForm(false)
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <ScreenTitle subtitle={snapshot.reachable ? null : COPY.chamber.offline}>{COPY.nav.greenhousesManage}</ScreenTitle>
        <div className="flex flex-wrap gap-2">
          <Link to="/chambers">
            <Button variant="secondary">{COPY.chamber.title}</Button>
          </Link>
          {canWrite ? (
            <Button
              variant="primary"
              onClick={() => {
                resetForm()
                setShowForm((current) => !current)
              }}
              aria-expanded={showForm}
            >
              {COPY.chamber.newGreenhouse}
            </Button>
          ) : null}
        </div>
      </div>

      {warned ? (
        <p role="status" aria-live="polite" className="text-sm font-semibold text-warning">
          {COPY.chamber.duplicateCode}
        </p>
      ) : null}

      {showForm ? (
        <Card as="section" className="flex flex-col gap-3">
          <SectionTitle id="greenhouse-form">{editing === null ? COPY.chamber.newGreenhouse : COPY.chamber.editGreenhouse}</SectionTitle>
          <TextField
            id="greenhouse-code"
            label={COPY.chamber.code}
            required
            value={code}
            error={errors.code ?? null}
            onValueChange={setCode}
          />
          <TextField
            id="greenhouse-name"
            label={COPY.chamber.name}
            required
            value={name}
            error={errors.name ?? null}
            onValueChange={setName}
          />
          <label className="flex items-center gap-2 text-sm font-semibold text-ink">
            <input
              type="checkbox"
              checked={isOwned}
              onChange={(event) => setIsOwned(event.target.checked)}
              className="size-4"
            />
            {COPY.chamber.owned}
          </label>
          <NumberField
            id="greenhouse-shelf-area"
            mode="count"
            label={COPY.chamber.shelfAreaM2}
            unit="م²"
            value={shelfAreaM2}
            error={errors.shelfArea ?? null}
            onValueChange={setShelfAreaM2}
          />
          <Select
            id="greenhouse-status-override"
            label={COPY.chamber.statusOverride}
            value={statusOverride}
            options={[
              { value: '', label: COPY.chamber.noStatusOverride },
              ...CHAMBER_STATES.map((state) => ({ value: state, label: COPY.chamberStates[state as keyof typeof COPY.chamberStates] })),
            ]}
            onChange={(value) => setStatusOverride(value)}
          />
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" block loading={writes.busy} onClick={() => void submit()}>
              {COPY.common.save}
            </Button>
            <Button
              variant="secondary"
              disabled={writes.busy}
              onClick={() => {
                resetForm()
                setShowForm(false)
              }}
            >
              {COPY.common.cancel}
            </Button>
          </div>
        </Card>
      ) : null}

      <ConfirmDialog
        open={deleting !== null}
        title={COPY.chamber.deleteGreenhouseConfirm}
        body={deleting === null ? null : `${deleting.code} — ${deleting.name}`}
        confirmLabel={COPY.common.delete}
        destructive
        busy={writes.busy}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleting(null)}
      />

      <DataTable
        caption={COPY.nav.greenhousesManage}
        columns={columns}
        rows={rows}
        rowKey={(row) => row.id}
        loading={greenhouses.loading}
        offline={!snapshot.reachable}
        pendingKeys={pending}
        onRetry={() => {
          void runtime.refresh({ collection: 'greenhouses' })
        }}
        empty={<EmptyState title={COPY.chamber.emptyManage} />}
      />
    </div>
  )
}