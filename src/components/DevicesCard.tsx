import { useState } from 'react'
import { COPY } from '@/src/lib/i18n'
import { formatAgo } from '@/src/lib/format'
import { deviceBody, type DeviceDraft, type DeviceRow } from '@/src/lib/adminModel'
import { sensorEndpointUrl } from '@/src/lib/liveEnvironment'
import { fetchDevices, postDevice, postDeviceRotateKey } from '@/src/hooks/api'
import { useApiResource } from '@/src/hooks/useApiResource'
import { useCollection } from '@/src/hooks/useRecords'
import { useAction } from '@/src/hooks/useWrites'
import type { ChamberRow } from '@/src/lib/chambers'
import { Bdi } from '@/src/components/Bdi'
import { RoleGate } from '@/src/components/primitives/RoleGate'
import { Button } from '@/src/components/primitives/Button'
import { ConfirmDialog } from '@/src/components/primitives/ConfirmDialog'
import { DataTable, type Column } from '@/src/components/primitives/DataTable'
import { ErrorState } from '@/src/components/primitives/ErrorState'
import { Select } from '@/src/components/primitives/Select'
import { TextField } from '@/src/components/primitives/TextField'
import { Card, Chip, SectionTitle, Skeleton } from '@/src/components/primitives/Surface'

/**
 * §4.27 device rows. `GET /devices` is a direct read and the two writes are the device routes
 * in `api/routes/telemetry.ts`, which answer with the plaintext key **exactly once** — so the
 * key lives in this component's state, is shown once, and is never handed to `enqueueWrite` or
 * to Dexie. Offline the form refuses with the reason instead of pretending the device was made.
 */

const EMPTY_DRAFT: DeviceDraft = { chamberId: '', name: '', deviceCode: '' }

export function DevicesCard(): React.JSX.Element {
  const devices = useApiResource((api) => fetchDevices(api), [], { isEmpty: (rows) => rows.length === 0 })
  const chambers = useCollection<ChamberRow>('greenhouses')
  const action = useAction()

  const [showForm, setShowForm] = useState(false)
  const [draft, setDraft] = useState<DeviceDraft>(EMPTY_DRAFT)
  const [errors, setErrors] = useState<Partial<Record<'chamberId' | 'name' | 'deviceCode', string>>>({})
  const [issuedKey, setIssuedKey] = useState<string | null>(null)
  const [rotating, setRotating] = useState<DeviceRow | null>(null)
  const [copied, setCopied] = useState<string | null>(null)

  const rows = devices.data ?? []
  const options = chambers.rows.map((chamber) => ({ value: chamber.id, label: chamber.name }))
  const endpoint = sensorEndpointUrl()

  const copyText = async (text: string, tag: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(tag)
      window.setTimeout(() => setCopied((current) => (current === tag ? null : current)), 1_500)
    } catch {
      // Clipboard permission can be denied; the value stays on screen and selectable.
    }
  }

  const submit = async (): Promise<void> => {
    const built = deviceBody(draft)
    const body = built.body
    setErrors(built.errors)
    if (body === null) {
      return
    }
    const created = await action.run((api) => postDevice(api, body), {
      needsConnection: COPY.settings.needsConnection,
    })
    if (created === null) {
      return
    }
    setIssuedKey(created.device_key)
    setDraft(EMPTY_DRAFT)
    setShowForm(false)
    devices.reload()
  }

  const confirmRotate = async (): Promise<void> => {
    if (rotating === null) {
      return
    }
    const rotated = await action.run((api) => postDeviceRotateKey(api, rotating.id), {
      needsConnection: COPY.settings.needsConnection,
    })
    const key = rotated?.device_key ?? null
    setRotating(null)
    if (key !== null) {
      setIssuedKey(key)
      devices.reload()
    }
  }

  const columns: Column<DeviceRow>[] = [
    { key: 'name', header: COPY.settings.deviceName, cell: (row) => <span className="font-semibold">{row.name}</span> },
    {
      key: 'code',
      header: COPY.settings.deviceCode,
      cell: (row) =>
        row.device_code === null || row.device_code === undefined ? (
          <span className="text-ink-3">{COPY.common.notAvailable}</span>
        ) : (
          <Bdi>{row.device_code}</Bdi>
        ),
    },
    { key: 'chamber', header: COPY.reports.chamberName, cell: (row) => <Bdi>{row.chamber_id}</Bdi> },
    {
      key: 'firmware',
      header: COPY.settings.firmware,
      cell: (row) => (row.firmware === null ? <span className="text-ink-3">{COPY.common.notAvailable}</span> : <Bdi>{row.firmware}</Bdi>),
    },
    {
      key: 'lastSeen',
      header: COPY.settings.lastSeen,
      cell: (row) => (row.last_seen_at === null ? <span className="text-ink-3">{COPY.common.notAvailable}</span> : <Bdi>{formatAgo(row.last_seen_at)}</Bdi>),
    },
    {
      key: 'key',
      header: COPY.settings.deviceKey,
      cell: (row) => (row.key_hash === null ? <Chip tone="warning">{COPY.settings.noKey}</Chip> : <Chip tone="success">{COPY.settings.keySet}</Chip>),
    },
    {
      key: 'actions',
      header: COPY.settings.rotateKey,
      cell: (row) => (
        <Button variant="secondary" loading={action.busy} onClick={() => setRotating(row)}>
          {COPY.settings.rotateKey}
        </Button>
      ),
    },
  ]

  return (
    <Card as="section" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SectionTitle id="devices-title">{COPY.settings.devices}</SectionTitle>
        <RoleGate permission="masterdata.write">
          <Button variant="primary" aria-expanded={showForm} onClick={() => setShowForm((current) => !current)}>
            {COPY.settings.newDevice}
          </Button>
        </RoleGate>
      </div>

      {issuedKey === null ? null : (
        <p role="status" aria-live="polite" className="flex flex-wrap items-center gap-2 rounded-[var(--radius-field)] bg-warning-soft px-3 py-2 text-sm font-semibold text-warning">
          <span>{COPY.settings.keyShownOnce}</span>
          <Bdi className="tabular-nums">{issuedKey}</Bdi>
          <Button variant="secondary" onClick={() => void copyText(issuedKey, 'key')}>
            {copied === 'key' ? COPY.settings.copied : COPY.settings.copy}
          </Button>
        </p>
      )}

      <div className="flex flex-col gap-1 rounded-[var(--radius-field)] border border-line p-3">
        <span className="text-xs font-semibold text-ink-3">{COPY.settings.endpoint}</span>
        <div className="flex flex-wrap items-center gap-2">
          <Bdi className="break-all text-sm text-ink">{endpoint}</Bdi>
          <Button variant="secondary" onClick={() => void copyText(endpoint, 'endpoint')}>
            {copied === 'endpoint' ? COPY.settings.copied : COPY.settings.copy}
          </Button>
        </div>
        <span className="text-xs text-ink-3">{COPY.settings.endpointHint}</span>
      </div>

      {showForm ? (
        <div className="flex flex-col gap-3 rounded-[var(--radius-field)] border border-line p-3">
          <Select
            id="device-chamber"
            label={COPY.reports.chamberName}
            required
            value={draft.chamberId}
            options={options}
            placeholder={COPY.cycle.errChamber}
            error={errors.chamberId ?? null}
            onChange={(value) => setDraft((current) => ({ ...current, chamberId: value }))}
          />
          <TextField
            id="device-name"
            label={COPY.settings.deviceName}
            required
            value={draft.name}
            error={errors.name ?? null}
            onValueChange={(value) => setDraft((current) => ({ ...current, name: value }))}
          />
          <TextField
            id="device-code"
            label={COPY.settings.deviceCode}
            hint={COPY.settings.deviceCodeHint}
            value={draft.deviceCode ?? ''}
            error={errors.deviceCode ?? null}
            placeholder="room_1"
            onValueChange={(value) => setDraft((current) => ({ ...current, deviceCode: value }))}
          />
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" block loading={action.busy} onClick={() => void submit()}>
              {COPY.common.save}
            </Button>
            <Button
              variant="secondary"
              disabled={action.busy}
              onClick={() => {
                setShowForm(false)
                setErrors({})
              }}
            >
              {COPY.common.cancel}
            </Button>
          </div>
        </div>
      ) : null}

      {devices.status === 'loading' ? (
        <div className="flex flex-col gap-2" role="status" aria-label={COPY.common.loading}>
          {Array.from({ length: 3 }, (_, index) => (
            <Skeleton key={index} className="h-12 w-full" />
          ))}
        </div>
      ) : devices.status === 'error' || devices.status === 'offline' ? (
        <div role="status" aria-live="polite">
          <ErrorState error={devices.error} onRetry={devices.reload} />
        </div>
      ) : (
        <DataTable
          caption={COPY.settings.devices}
          columns={columns}
          rows={rows}
          rowKey={(row) => row.id}
          onRetry={devices.reload}
          empty={<p className="p-4 text-center text-sm text-ink-3">{COPY.common.noResults}</p>}
        />
      )}

      <ConfirmDialog
        open={rotating !== null}
        title={COPY.settings.rotateKey}
        body={rotating === null ? null : `${rotating.name} — ${COPY.settings.keyRotateConfirm}`}
        confirmLabel={COPY.common.confirm}
        destructive
        busy={action.busy}
        onConfirm={() => void confirmRotate()}
        onCancel={() => setRotating(null)}
      />
    </Card>
  )
}
