import { useState } from 'react'
import { COPY } from '@/src/lib/i18n'
import { milliValue, moneyPiastres, integerText } from '@/src/lib/format'
import {
  LIMIT_ROLES,
  appSettingsBody,
  approvalLimitsBody,
  isPin,
  roleLabel,
  thresholdLines,
  type AppSettingsDraft,
  type LimitRoleKey,
  type LimitsDraft,
} from '@/src/lib/adminModel'
import { fetchSettings, fetchUsers, patchSetting, postPinChange } from '@/src/hooks/api'
import { useApiResource } from '@/src/hooks/useApiResource'
import { useAction } from '@/src/hooks/useWrites'
import { useSession } from '@/src/hooks/useSession'
import { Bdi } from '@/src/components/Bdi'
import { AuditCard } from '@/src/components/AuditCard'
import { DevicesCard } from '@/src/components/DevicesCard'
import { RoleGate } from '@/src/components/primitives/RoleGate'
import { Button } from '@/src/components/primitives/Button'
import { EmptyState } from '@/src/components/primitives/EmptyState'
import { ErrorState } from '@/src/components/primitives/ErrorState'
import { NumberField } from '@/src/components/primitives/NumberField'
import { PinField } from '@/src/components/primitives/PinField'
import { Select } from '@/src/components/primitives/Select'
import { Card, Chip, ScreenTitle, SectionTitle, Skeleton } from '@/src/components/primitives/Surface'

/**
 * `/settings` — PLAN §4.27. `GET /settings` is a direct read (`settings` is not a sync
 * collection), and every write is `PATCH /settings/:key` with the document's own `rev` as
 * `If-Match`. The plan names farm name, default variety and phase durations: the `app` document
 * publishes none of them, so those are stated as missing (Backend ask) and the two fields the
 * server really accepts are the two the farmer can edit. `thresholds` and `allocation` are shown
 * read-only — `PATCH /settings/:key` merges at the top level, so a nested per-phase write would
 * replace the whole map (deviation, reported with F6).
 */

const TOGGLE_OPTIONS = [
  { value: 'true', label: COPY.settings.on },
  { value: 'false', label: COPY.settings.off },
]

const EMPTY_LIMITS: LimitsDraft = {
  owner: '',
  supervisor: '',
  harvesting_lead: '',
  storekeeper: '',
  accountant: '',
  ownerNoLimit: false,
}

/** A threshold the document does not carry stays «—» — a zero is a real limit, not a missing one. */
function thresholdText(milli: number | null): string {
  return milli === null ? COPY.common.notAvailable : milliValue(milli)
}

export function SettingsScreen(): React.JSX.Element {
  const session = useSession()
  const settings = useApiResource((api) => fetchSettings(api), [])
  const users = useApiResource((api) => fetchUsers(api), [], { enabled: session.canAny(['audit.read']) })
  const action = useAction()

  const [appOverrides, setAppOverrides] = useState<Partial<AppSettingsDraft>>({})
  const [limitOverrides, setLimitOverrides] = useState<Partial<LimitsDraft>>({})
  const [currentPin, setCurrentPin] = useState('')
  const [newPin, setNewPin] = useState('')
  const [pinError, setPinError] = useState<string | null>(null)

  const bundle = settings.data
  const app = bundle?.app ?? null
  const limits = bundle?.approval_limits ?? null
  const thresholds = bundle?.thresholds ?? undefined
  const allocation = bundle?.allocation ?? null

  const appDraft: AppSettingsDraft = {
    creditEnforcement: appOverrides.creditEnforcement ?? (app?.credit_enforcement ?? false),
    editWindowHours: appOverrides.editWindowHours ?? (app === null ? '' : String(app.production_edit_window_hours)),
  }
  const limitsDraft: LimitsDraft = { ...EMPTY_LIMITS, ...limitOverrides }

  const builtApp = app === null ? { errors: {}, body: null } : appSettingsBody(app, appDraft)
  const builtLimits = limits === null ? { errors: {}, body: null } : approvalLimitsBody(limits, limitsDraft)

  const saveApp = async (): Promise<void> => {
    const body = builtApp.body
    if (app === null || body === null) {
      return
    }
    const saved = await action.run((api) => patchSetting(api, 'app', body, app.rev), {
      success: COPY.settings.saved,
      needsConnection: COPY.settings.needsConnection,
    })
    if (saved !== null) {
      setAppOverrides({})
      settings.reload()
    }
  }

  const saveLimits = async (): Promise<void> => {
    const body = builtLimits.body
    if (limits === null || body === null) {
      return
    }
    const saved = await action.run((api) => patchSetting(api, 'approval_limits', body, limits.rev), {
      success: COPY.settings.saved,
      needsConnection: COPY.settings.needsConnection,
    })
    if (saved !== null) {
      setLimitOverrides({})
      settings.reload()
    }
  }

  const savePin = async (): Promise<void> => {
    if (!isPin(currentPin) || !isPin(newPin)) {
      setPinError(COPY.settings.pinMismatch)
      return
    }
    setPinError(null)
    const changed = await action.run(
      async (api) => {
        await postPinChange(api, { current_pin: currentPin, new_pin: newPin })
        return true
      },
      { success: COPY.users.pinChanged, needsConnection: COPY.settings.needsConnection },
    )
    if (changed === true) {
      // Neither PIN stays in memory: the server hashed them and the screen has no reason to keep them.
      setCurrentPin('')
      setNewPin('')
      session.markPinChanged()
    }
  }

  const actorNames = new Map((users.data ?? []).map((row) => [row.id, row.name]))

  return (
    <div className="flex flex-col gap-4">
      <ScreenTitle subtitle={session.user?.name ?? null}>{COPY.settings.title}</ScreenTitle>

      {settings.status === 'loading' ? (
        <div className="flex flex-col gap-3" role="status" aria-label={COPY.common.loading}>
          {Array.from({ length: 3 }, (_, index) => (
            <Skeleton key={index} className="h-40 w-full" />
          ))}
        </div>
      ) : settings.status === 'error' || settings.status === 'offline' ? (
        <div role="status" aria-live="polite">
          <ErrorState error={settings.error} onRetry={settings.reload} />
        </div>
      ) : bundle === null ? (
        <EmptyState title={COPY.common.noResults} />
      ) : (
        <>
          <Card as="section" className="flex flex-col gap-3">
            <SectionTitle id="settings-app">{COPY.settings.app}</SectionTitle>
            <p role="status" className="text-xs text-ink-3">
              {COPY.settings.notPublished}
            </p>
            <Select
              id="setting-credit"
              label={COPY.settings.creditEnforcement}
              value={String(appDraft.creditEnforcement)}
              options={TOGGLE_OPTIONS}
              onChange={(value) => setAppOverrides((current) => ({ ...current, creditEnforcement: value === 'true' }))}
            />
            <NumberField
              id="setting-edit-window"
              mode="count"
              label={COPY.settings.editWindow}
              unit={COPY.common.hoursUnit}
              value={appDraft.editWindowHours}
              error={builtApp.errors.editWindowHours ?? null}
              onValueChange={(value) => setAppOverrides((current) => ({ ...current, editWindowHours: value }))}
            />
            <Button variant="primary" block loading={action.busy} disabled={builtApp.body === null} onClick={() => void saveApp()}>
              {COPY.common.save}
            </Button>

            <ul className="flex flex-col divide-y divide-line">
              <li className="flex min-h-[var(--size-touch)] items-center justify-between gap-3 py-2">
                <span className="text-sm text-ink-2">{COPY.settings.currency}</span>
                <Bdi className="tabular-nums font-semibold">{app?.currency ?? COPY.common.notAvailable}</Bdi>
              </li>
              <li className="flex min-h-[var(--size-touch)] items-center justify-between gap-3 py-2">
                <span className="text-sm text-ink-2">{COPY.settings.timezone}</span>
                <Bdi className="text-sm font-semibold">{app?.timezone ?? COPY.common.notAvailable}</Bdi>
              </li>
              <li className="flex min-h-[var(--size-touch)] items-center justify-between gap-3 py-2">
                <span className="text-sm text-ink-2">{COPY.settings.writeMode}</span>
                <Bdi className="text-sm font-semibold">{app?.write_mode ?? COPY.common.notAvailable}</Bdi>
              </li>
              <li className="flex min-h-[var(--size-touch)] items-center justify-between gap-3 py-2">
                <span className="text-sm text-ink-2">{COPY.settings.schemaVersion}</span>
                <Bdi className="tabular-nums font-semibold">{integerText(app?.schema_version ?? null)}</Bdi>
              </li>
            </ul>
            <p className="text-xs text-ink-3">{COPY.settings.serverFixed}</p>
          </Card>

          <Card as="section" className="flex flex-col gap-3">
            <SectionTitle id="settings-limits">{COPY.settings.approvalLimits}</SectionTitle>
            {LIMIT_ROLES.map((role: LimitRoleKey) => {
              const current = limits === null ? null : limits[role]
              return (
                <NumberField
                  key={role}
                  id={`limit-${role}`}
                  mode="money"
                  label={`${COPY.settings.limitFor} — ${roleLabel(role)}`}
                  unit={COPY.common.egp}
                  placeholder={current === null ? COPY.settings.noLimit : moneyPiastres(current)}
                  value={limitsDraft[role]}
                  error={builtLimits.errors[role] ?? null}
                  onValueChange={(value) => setLimitOverrides((existing) => ({ ...existing, [role]: value }))}
                />
              )
            })}
            <button
              type="button"
              aria-pressed={limitsDraft.ownerNoLimit}
              onClick={() => setLimitOverrides((existing) => ({ ...existing, ownerNoLimit: !existing.ownerNoLimit }))}
              className="min-h-[var(--size-touch)] self-start rounded-[var(--radius-chip)] border border-line bg-surface-2 px-3 text-xs font-semibold text-gold-400"
            >
              {COPY.settings.noLimit}
            </button>
            <Button variant="primary" block loading={action.busy} disabled={builtLimits.body === null} onClick={() => void saveLimits()}>
              {COPY.common.save}
            </Button>
          </Card>

          <Card as="section" className="flex flex-col gap-3">
            <SectionTitle id="settings-pin">{COPY.settings.myPin}</SectionTitle>
            <PinField
              id="pin-current"
              label={COPY.settings.oldPin}
              value={currentPin}
              error={pinError}
              data-testid="pin-current"
              onValueChange={setCurrentPin}
            />
            <PinField
              id="pin-next"
              label={COPY.settings.newPin}
              value={newPin}
              data-testid="pin-next"
              onValueChange={setNewPin}
            />
            <Button variant="primary" block loading={action.busy} onClick={() => void savePin()}>
              {COPY.settings.changePin}
            </Button>
          </Card>

          <Card as="section" className="flex flex-col gap-3">
            <SectionTitle id="settings-thresholds">{COPY.settings.thresholds}</SectionTitle>
            <ul className="flex flex-col divide-y divide-line">
              {thresholdLines(thresholds).map((line) => (
                <li key={line.phase} className="flex flex-col gap-1 py-2">
                  <span className="text-sm font-semibold text-ink">{`${COPY.settings.phase} — ${COPY.phases[line.phase]}`}</span>
                  {line.airMin === null && line.airMax === null && line.humidityMin === null && line.humidityMax === null && line.co2Max === null ? (
                    <span className="text-xs text-ink-3">{COPY.settings.limitsMissing}</span>
                  ) : (
                    <span className="flex flex-wrap gap-2 text-sm text-ink-2">
                      <Chip>
                        {`${COPY.metrics.air_temp} ${COPY.settings.min}`}
                        <Bdi className="tabular-nums">{thresholdText(line.airMin)}</Bdi>
                      </Chip>
                      <Chip>
                        {`${COPY.metrics.air_temp} ${COPY.settings.max}`}
                        <Bdi className="tabular-nums">{thresholdText(line.airMax)}</Bdi>
                      </Chip>
                      <Chip>
                        {`${COPY.metrics.humidity} ${COPY.settings.min}`}
                        <Bdi className="tabular-nums">{thresholdText(line.humidityMin)}</Bdi>
                      </Chip>
                      <Chip>
                        {`${COPY.metrics.humidity} ${COPY.settings.max}`}
                        <Bdi className="tabular-nums">{thresholdText(line.humidityMax)}</Bdi>
                      </Chip>
                      <Chip>
                        {`${COPY.metrics.co2} ${COPY.settings.max}`}
                        <Bdi className="tabular-nums">{thresholdText(line.co2Max)}</Bdi>
                      </Chip>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </Card>

          {allocation === null ? null : (
            <Card as="section" className="flex flex-col gap-3">
              <SectionTitle id="settings-allocation">{COPY.reports.allocation}</SectionTitle>
              <ul className="flex flex-col divide-y divide-line">
                <li className="flex min-h-[var(--size-touch)] items-center justify-between gap-3 py-2">
                  <span className="text-sm text-ink-2">{COPY.reports.allocationBasis}</span>
                  <Bdi className="text-sm font-semibold">{allocation.overhead_basis}</Bdi>
                </li>
                <li className="flex min-h-[var(--size-touch)] items-center justify-between gap-3 py-2">
                  <span className="text-sm text-ink-2">{COPY.reports.labour}</span>
                  <Bdi className="text-sm font-semibold">{allocation.labour_basis}</Bdi>
                </li>
                <li className="flex min-h-[var(--size-touch)] items-center justify-between gap-3 py-2">
                  <span className="text-sm text-ink-2">{COPY.reports.depreciation}</span>
                  <Bdi className="text-sm font-semibold">{allocation.depreciation_basis}</Bdi>
                </li>
              </ul>
            </Card>
          )}

          <DevicesCard />

          <RoleGate permission="audit.read">
            <AuditCard actorNames={actorNames} />
          </RoleGate>
        </>
      )}
    </div>
  )
}
