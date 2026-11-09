import { useRef, useState } from 'react'
import { Camera, ImageUp, Stethoscope } from 'lucide-react'
import { COPY } from '@/src/lib/i18n'
import { isoDateToday } from '@/src/lib/format'
import { localRecordId, dedupeCycles } from '@/src/lib/cycleRules'
import { useCollection } from '@/src/hooks/useRecords'
import { useAction, useWrite } from '@/src/hooks/useWrites'
import { getRuntime } from '@/src/hooks/runtime'
import { postDiagnose } from '@/src/hooks/api'
import type { ChamberRow, CycleRow } from '@/src/lib/chambers'
import type { OperationalTask } from '@/src/lib/data/schema/group-cycles'
import {
  LOG_SHIFTS,
  LOG_TASKS,
  diagnoseBody,
  opsLogBody,
  photoCaption,
  readPhoto,
  saveLocalPhoto,
  toggleTask,
  type LogShift,
  type OpsLogDraft,
  type OpsLogField,
  type PhotoPick,
} from '@/src/lib/diagnoseModel'
import { Bdi } from '@/src/components/Bdi'
import { Button } from '@/src/components/primitives/Button'
import { Card, ScreenTitle, Skeleton } from '@/src/components/primitives/Surface'
import { DatePicker } from '@/src/components/primitives/DatePicker'
import { TextArea } from '@/src/components/primitives/TextField'

/**
 * AI diagnose (PLAN §4.25, §6.3). The endpoint answers 501 today, so this screen ships
 * the two things that are real: the sample stays on the device, and the observation goes
 * into the operational log. Nothing here invents a diagnosis — the result card only
 * renders bytes the server sent, and the server has never sent any.
 */

const MAX_NOTE = 500

interface ChipOption {
  id: string
  label: string
}

function ChipGroup({
  legend,
  options,
  value,
  onSelect,
}: {
  legend: string
  options: ChipOption[]
  value: string
  onSelect: (id: string) => void
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm font-semibold text-ink">{legend}</p>
      <div className="flex flex-wrap gap-2" role="group" aria-label={legend}>
        {options.map((option) => (
          <Button
            key={option.id}
            variant={value === option.id ? 'primary' : 'secondary'}
            aria-pressed={value === option.id}
            onClick={() => onSelect(option.id)}
          >
            <Bdi>{option.label}</Bdi>
          </Button>
        ))}
      </div>
    </div>
  )
}

function fieldError(errors: Partial<Record<OpsLogField, string>>, key: OpsLogField): React.JSX.Element | null {
  const message = errors[key]
  return message === undefined ? null : (
    <p role="alert" className="text-xs font-semibold text-danger-strong">
      {message}
    </p>
  )
}

export function AiDiagnoseScreen(): React.JSX.Element {
  const runtime = getRuntime()
  const action = useAction()
  const writes = useWrite()
  const chambers = useCollection<ChamberRow>('greenhouses')
  const cycles = useCollection<CycleRow>('cycles')
  const cameraRef = useRef<HTMLInputElement>(null)
  const galleryRef = useRef<HTMLInputElement>(null)

  const [chamberId, setChamberId] = useState('')
  const [cycleId, setCycleId] = useState('')
  const [note, setNote] = useState('')
  const [date, setDate] = useState(isoDateToday)
  const [shift, setShift] = useState<LogShift | ''>('')
  const [tasks, setTasks] = useState<OperationalTask[]>(['inspection'])
  const [photo, setPhoto] = useState<PhotoPick | null>(null)
  const [errors, setErrors] = useState<Partial<Record<OpsLogField, string>>>({})
  const [message, setMessage] = useState<string | null>(null)
  /** The only diagnosis this screen can show is the one the server actually sent. */
  const [result, setResult] = useState<unknown | null>(null)

  const chamberChips: ChipOption[] = chambers.rows.map((chamber) => ({
    id: chamber.id,
    label: `${chamber.code} · ${chamber.name}`,
  }))
  const cycleChips: ChipOption[] = dedupeCycles(cycles.rows)
    .filter((cycle) => cycle.status === 'active' && (chamberId === '' || cycle.greenhouse_id === chamberId))
    .map((cycle) => ({ id: cycle.id, label: cycle.batch_id ?? cycle.cycle_number }))
  const pickedCycle = cycles.rows.find((cycle) => cycle.id === cycleId) ?? null

  const draft: OpsLogDraft = { chamberId, cycleId, date, shift, tasks, note }
  const caption = photo === null ? note.trim() : photoCaption(photo.name, note)

  const pickFile = async (file: File | undefined): Promise<void> => {
    setMessage(null)
    if (file === undefined) {
      return
    }
    try {
      const next = await readPhoto(file)
      await saveLocalPhoto(runtime.db, next, { chamberId, cycleId })
      setPhoto(next)
      runtime.toast('success', COPY.ai.photoSaved)
    } catch {
      // The file never became a readable image: say which half failed, keep the sample unsent.
      setMessage(COPY.ai.readFailed)
    }
  }

  const send = async (): Promise<void> => {
    if (chamberId === '') {
      setErrors({ chamber: COPY.cycle.errChamber })
      setMessage(null)
      return
    }
    setErrors({})
    if (photo === null) {
      setMessage(COPY.ai.noPhoto)
      return
    }
    setMessage(null)
    const answer = await action.run(
      (api) =>
        postDiagnose(
          api,
          diagnoseBody({ chamberId, cycleId, caption, photo }),
        ),
      { needsConnection: COPY.ai.offline, guards: { AI_NOT_CONFIGURED: COPY.ai.unavailable } },
    )
    if (answer === null) {
      setResult(null)
      return
    }
    setResult(answer)
  }

  const refusal = action.error !== null && (action.error.code === 'AI_NOT_CONFIGURED' || action.error.status === 501)

  const log = async (): Promise<void> => {
    const built = opsLogBody(draft, pickedCycle?.current_phase ?? null)
    setErrors(built.errors)
    if (built.body === null) {
      return
    }
    const payload = { ...built.body, notes: caption === '' ? null : caption }
    const queued = await writes.write(
      { collection: 'operational_logs', op: 'create', docId: localRecordId(), payload },
      { success: COPY.opsLog.saved },
    )
    if (queued) {
      setNote('')
      setShift('')
    }
  }

  if (chambers.loading || cycles.loading) {
    return (
      <div className="flex flex-col gap-4">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="min-h-[var(--size-chamber-card)] w-full" />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <ScreenTitle subtitle={COPY.ai.help}>{COPY.ai.title}</ScreenTitle>

      <Card as="section" className="flex flex-col gap-3">
        {chamberChips.length === 0 ? (
          <p className="text-sm font-semibold text-ink-2">{COPY.chamber.empty}</p>
        ) : (
          <ChipGroup legend={COPY.cycle.chamber} options={chamberChips} value={chamberId} onSelect={setChamberId} />
        )}
        {fieldError(errors, 'chamber')}

        {cycleChips.length === 0 ? (
          <p className="text-sm font-semibold text-ink-2">{COPY.opsLog.noActiveCycle}</p>
        ) : (
          <ChipGroup legend={COPY.harvest.cycle} options={cycleChips} value={cycleId} onSelect={setCycleId} />
        )}
        {fieldError(errors, 'cycle')}

        <div className="flex flex-wrap gap-2">
          <Button
            variant="primary"
            size="key"
            icon={<Camera size={20} aria-hidden="true" />}
            onClick={() => cameraRef.current?.click()}
          >
            {COPY.ai.capture}
          </Button>
          <Button
            variant="secondary"
            icon={<ImageUp size={18} aria-hidden="true" />}
            onClick={() => galleryRef.current?.click()}
          >
            {COPY.ai.pickPhoto}
          </Button>
        </div>
        <input
          ref={cameraRef}
          id="ai-camera-file"
          type="file"
          accept="image/*"
          capture="environment"
          aria-label={COPY.ai.capture}
          className="sr-only"
          onChange={(event) => void pickFile(event.target.files?.[0])}
        />
        <input
          ref={galleryRef}
          id="ai-gallery-file"
          type="file"
          accept="image/*"
          aria-label={COPY.ai.pickPhoto}
          className="sr-only"
          onChange={(event) => void pickFile(event.target.files?.[0])}
        />

        <div aria-live="polite" className="flex flex-col gap-1">
          {photo === null ? null : (
            <p className="text-sm font-semibold text-success">
              {`${COPY.ai.photoLabel}: `}
              <Bdi>{photo.name}</Bdi>
              {' — '}
              {COPY.ai.photoSaved}
            </p>
          )}
          {photo === null ? null : <p className="text-xs text-ink-2">{COPY.ai.deviceOnly}</p>}
          {message === null ? null : <p className="text-sm font-semibold text-warning">{message}</p>}
          {action.busy ? <p className="text-sm font-semibold text-ink-2">{COPY.ai.resultPending}</p> : null}
        </div>

        <Button variant="primary" block loading={action.busy} icon={<Stethoscope size={18} aria-hidden="true" />} onClick={() => void send()}>
          {COPY.ai.send}
        </Button>
      </Card>

      {result === null ? null : (
        /*
         * The endpoint has never answered 200, so no response shape is published and the
         * Arabic disease name + «خطة العلاج الفورية» bullets (§4.25) have nothing to bind to.
         * What is certain is that nothing here may look like a diagnosis the server did not
         * send: the payload shows as the technical token it is, and the Backend ask asks for
         * the real field names.
         */
        <Card as="section" className="flex flex-col gap-2">
          <h2 className="text-lg font-semibold text-gold-400">{COPY.ai.diagnosis}</h2>
          <p className="text-sm text-ink">
            <Bdi>{JSON.stringify(result)}</Bdi>
          </p>
          <p className="text-xs text-ink-2">{COPY.ai.treatment}</p>
        </Card>
      )}

      {refusal ? (
        <Card as="section" className="flex flex-col gap-2 bg-warning-soft">
          <h2 className="text-lg font-semibold text-ink">{COPY.ai.title}</h2>
          <p role="status" className="text-sm font-semibold text-warning-strong">
            {COPY.ai.unavailable}
          </p>
        </Card>
      ) : null}

      <Card as="section" className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold text-gold-400">{COPY.opsLog.title}</h2>
        <p className="text-sm text-ink-2">{COPY.opsLog.help}</p>

        <DatePicker
          id="ai-log-date"
          label={COPY.opsLog.date}
          value={date}
          required
          onValueChange={(iso) => {
            setDate(iso)
            setErrors((current) => ({ ...current, date: undefined }))
          }}
        />
        {fieldError(errors, 'date')}

        <div className="flex flex-col gap-2">
          <p className="text-sm font-semibold text-ink">{COPY.opsLog.shift}</p>
          <div className="flex flex-wrap gap-2" role="group" aria-label={COPY.opsLog.shift}>
            {LOG_SHIFTS.map((item) => (
              <Button
                key={item}
                variant={shift === item ? 'primary' : 'secondary'}
                aria-pressed={shift === item}
                onClick={() => {
                  setShift(item)
                  setErrors((current) => ({ ...current, shift: undefined }))
                }}
              >
                {COPY.shifts[item]}
              </Button>
            ))}
          </div>
          {fieldError(errors, 'shift')}
        </div>

        <div className="flex flex-col gap-2">
          <p className="text-sm font-semibold text-ink">{COPY.opsLog.tasks}</p>
          <div className="flex flex-wrap gap-2" role="group" aria-label={COPY.opsLog.tasks}>
            {LOG_TASKS.map((item) => (
              <Button
                key={item}
                variant={tasks.includes(item) ? 'primary' : 'secondary'}
                aria-pressed={tasks.includes(item)}
                onClick={() => {
                  setTasks((current) => toggleTask(current, item))
                  setErrors((current) => ({ ...current, tasks: undefined }))
                }}
              >
                {COPY.tasks[item]}
              </Button>
            ))}
          </div>
          {fieldError(errors, 'tasks')}
        </div>

        <TextArea
          id="ai-log-note"
          label={COPY.opsLog.note}
          value={note}
          maxLength={MAX_NOTE}
          onValueChange={(value) => setNote(value)}
        />

        <Button variant={photo === null ? 'secondary' : 'primary'} block loading={writes.busy} onClick={() => void log()}>
          {photo === null ? COPY.opsLog.save : COPY.ai.logInstead}
        </Button>
      </Card>
    </div>
  )
}
