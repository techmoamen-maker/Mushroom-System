import { upsertRecords, type MushroomDb } from '@/src/lib/data/db'
import { COPY } from '@/src/lib/i18n'
import { isoDateParts } from '@/src/lib/format'
import { localRecordId } from '@/src/lib/cycleRules'
import type { CyclePhase } from '@/src/lib/data/schema/conventions'
import type { OperationalLogDoc, OperationalTask } from '@/src/lib/data/schema/group-cycles'

/**
 * AI diagnose rules (PLAN §4.25, §6.3). The endpoint is a 501 today, so nothing here
 * may invent a diagnosis: the model's job is the honest payload, the device-only photo,
 * and the operational-log fallback that keeps the clinical workflow moving.
 */

/**
 * Not a sync collection: `SYNC_COLLECTIONS` (`src/lib/data/sync.ts:20`) never lists it and
 * `pathFor` (`src/lib/data/outbox.ts:50`) has no route for it, so a write here can only ever
 * be a local row. That is the whole point — the sample stays on the phone (§4.25, INV-5).
 */
export const LOCAL_MEDIA_COLLECTION = 'local-media'

export interface PhotoPick {
  id: string
  name: string
  mime: string
  size_bytes: number
  data_url: string
}

export type LogShift = OperationalLogDoc['shift']

/** A camera or gallery pick, read into a data URL so the bytes survive a reload. */
export function readPhoto(file: File): Promise<PhotoPick> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = (): void => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : ''
      if (dataUrl === '') {
        reject(new Error(COPY.ai.readFailed))
        return
      }
      resolve({
        id: localRecordId(),
        name: file.name,
        mime: file.type === '' ? 'image/jpeg' : file.type,
        size_bytes: file.size,
        data_url: dataUrl,
      })
    }
    reader.onerror = (): void => {
      reject(new Error(COPY.ai.readFailed))
    }
    reader.readAsDataURL(file)
  })
}

export async function saveLocalPhoto(
  db: MushroomDb,
  photo: PhotoPick,
  context: { chamberId: string; cycleId: string },
): Promise<void> {
  const stamp = new Date().toISOString()
  await upsertRecords(db, LOCAL_MEDIA_COLLECTION, [
    {
      id: photo.id,
      kind: 'sample_photo',
      name: photo.name,
      mime: photo.mime,
      size_bytes: photo.size_bytes,
      data_url: photo.data_url,
      chamber_id: context.chamberId,
      cycle_id: context.cycleId,
      created_at: stamp,
      updated_at: stamp,
    },
  ])
}

/**
 * `POST /ai/diagnose` is documented as multipart, but the shared `ApiClient.send`
 * (`src/lib/data/api-client.ts:50`) always sets `content-type: application/json`, and that
 * file is backend-owned. So the reference goes as JSON and the bytes stay on the device —
 * recorded as a Deviation and a Backend ask (accept a multipart field, or a separate upload).
 */
export function diagnoseBody(input: {
  chamberId: string
  cycleId: string
  caption: string
  photo: PhotoPick
}): Record<string, unknown> {
  return {
    chamber_id: input.chamberId,
    // A chamber between cycles still has a sample; only the log form needs a cycle.
    cycle_id: input.cycleId === '' ? null : input.cycleId,
    symptom: input.caption,
    photo: {
      id: input.photo.id,
      name: input.photo.name,
      mime: input.photo.mime,
      size_bytes: input.photo.size_bytes,
      stored: 'device',
    },
  }
}

/** The caption the log carries: the sample's own file name, then whatever the farmer saw. */
export function photoCaption(name: string, note: string): string {
  const trimmed = note.trim()
  const head = `${COPY.ai.photoPrefix} ${name}`
  return trimmed === '' ? head : `${head} — ${trimmed}`
}

export interface OpsLogDraft {
  chamberId: string
  cycleId: string
  date: string
  shift: LogShift | ''
  tasks: OperationalTask[]
  note: string
}

export type OpsLogField = 'chamber' | 'cycle' | 'date' | 'shift' | 'tasks'

/**
 * `operationalLogConfig` (`api/lib/resources.ts:327-341`) requires six fields and whitelists
 * seven. `phase` is not picked: it is the cycle's own current phase, which the cache carries,
 * so the form never offers a phase the server would not already know.
 *
 * The server accepts an empty `tasks` array; one tap on a chip is a cheaper promise than a
 * row with no task in it, so the client asks for at least one.
 */
export function opsLogBody(draft: OpsLogDraft, phase: CyclePhase | null): {
  errors: Partial<Record<OpsLogField, string>>
  body: Record<string, unknown> | null
} {
  const errors: Partial<Record<OpsLogField, string>> = {}
  if (draft.chamberId === '') {
    errors.chamber = COPY.cycle.errChamber
  }
  if (draft.cycleId === '') {
    errors.cycle = COPY.harvest.pickCycle
  }
  if (isoDateParts(draft.date) === null) {
    errors.date = COPY.fields.errIncomplete
  }
  if (draft.shift === '') {
    errors.shift = COPY.opsLog.errShift
  }
  if (draft.tasks.length === 0) {
    errors.tasks = COPY.opsLog.errTasks
  }
  if (phase === null) {
    // A cycle the cache does not have yet has no server-owned phase to log against.
    errors.cycle = COPY.opsLog.noActiveCycle
  }
  if (Object.keys(errors).length > 0) {
    return { errors, body: null }
  }
  return {
    errors,
    body: {
      cycle_id: draft.cycleId,
      chamber_id: draft.chamberId,
      log_date: draft.date,
      shift: draft.shift,
      phase,
      tasks: [...draft.tasks],
      notes: draft.note.trim() === '' ? null : draft.note.trim(),
    },
  }
}

export const LOG_SHIFTS: readonly LogShift[] = ['morning', 'evening', 'night']

export const LOG_TASKS: readonly OperationalTask[] = [
  'watering',
  'spraying',
  'fan_adjust',
  'sanitation',
  'inspection',
  'other',
]

/** One-tap toggle: a chip list the farmer can use with gloves on (§6.1). */
export function toggleTask(tasks: readonly OperationalTask[], task: OperationalTask): OperationalTask[] {
  return tasks.includes(task) ? tasks.filter((item) => item !== task) : [...tasks, task]
}
