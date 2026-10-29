import { describe, expect, it } from 'vitest'
import { COPY } from '@/src/lib/i18n'
import { createDb } from '@/src/lib/data/db'
import {
  LOCAL_MEDIA_COLLECTION,
  diagnoseBody,
  opsLogBody,
  photoCaption,
  readPhoto,
  saveLocalPhoto,
  toggleTask,
} from '@/src/lib/diagnoseModel'

/**
 * PLAN §4.25/§6.3. Three promises hold this screen together: the sample never leaves the
 * device, the payload carries only the fields `operationalLogConfig` reads
 * (`api/lib/resources.ts:327-341`), and the phase comes from the cycle rather than a picker.
 */

const DRAFT = {
  chamberId: '12',
  cycleId: '41',
  date: '2026-10-24',
  shift: 'morning' as const,
  tasks: ['inspection' as const],
  note: 'بقع بنية على سطح الكومبوست',
}

function samplePhoto() {
  return {
    id: 'local-test',
    name: 'sample.jpg',
    mime: 'image/jpeg',
    size_bytes: 1024,
    data_url: 'data:image/jpeg;base64,AAAA',
  }
}

describe('opsLogBody (§4.25 fallback)', () => {
  it('sends exactly the fields the server whitelist accepts', () => {
    const built = opsLogBody(DRAFT, 'casing')
    expect(built.errors).toEqual({})
    expect(built.body).not.toBeNull()
    if (built.body === null) {
      return
    }
    expect(Object.keys(built.body).sort()).toEqual(
      ['chamber_id', 'cycle_id', 'log_date', 'notes', 'phase', 'shift', 'tasks'].sort(),
    )
    expect(built.body['phase']).toBe('casing')
    expect(built.body['tasks']).toEqual(['inspection'])
  })

  it('names every missing required field in Arabic instead of queueing a row the server refuses', () => {
    const built = opsLogBody(
      { chamberId: '', cycleId: '', date: 'nope', shift: '', tasks: [], note: '' },
      null,
    )
    expect(built.body).toBeNull()
    expect(built.errors.chamber).toBe(COPY.cycle.errChamber)
    expect(built.errors.cycle).toBe(COPY.opsLog.noActiveCycle)
    expect(built.errors.date).toBe(COPY.fields.errIncomplete)
    expect(built.errors.shift).toBe(COPY.opsLog.errShift)
    expect(built.errors.tasks).toBe(COPY.opsLog.errTasks)
  })

  it('sends a null note rather than an empty string', () => {
    const built = opsLogBody({ ...DRAFT, note: '   ' }, 'pinning')
    expect(built.body?.['notes']).toBeNull()
  })
})

describe('the photo half (§4.25)', () => {
  it('keeps the caption as the log text and the file name as its anchor', () => {
    expect(photoCaption('sample.jpg', 'عفن أحمر')).toBe(`${COPY.ai.photoPrefix} sample.jpg — عفن أحمر`)
    expect(photoCaption('sample.jpg', '  ')).toBe(`${COPY.ai.photoPrefix} sample.jpg`)
  })

  it('sends a reference, never the bytes', () => {
    const body = diagnoseBody({
      chamberId: '12',
      cycleId: '41',
      caption: 'صورة العينة sample.jpg',
      photo: samplePhoto(),
    })
    const wire = JSON.stringify(body)
    expect(wire).not.toContain('data:image')
    expect(body['photo']).toMatchObject({ id: 'local-test', name: 'sample.jpg', stored: 'device' })
  })

  it('stores the sample on the device and queues nothing', async () => {
    const db = createDb(`diagnose-photo-${Math.random().toString(36).slice(2)}`)
    const photo = samplePhoto()
    await saveLocalPhoto(db, photo, { chamberId: '12', cycleId: '41' })

    const rows = await db.docs.where('collection').equals(LOCAL_MEDIA_COLLECTION).toArray()
    expect(rows).toHaveLength(1)
    expect(rows[0]?.id).toBe('local-test')
    expect(rows[0]?.data['data_url']).toBe(photo.data_url)
    // The outbox would promise a delivery this app can never make.
    expect(await db.outbox.toArray()).toEqual([])
  })

  it('reads a picked file into a data url the cache can hold', async () => {
    const file = new File([new Uint8Array([1, 2, 3])], 'sample.jpg', { type: 'image/jpeg' })
    const photo = await readPhoto(file)
    expect(photo.name).toBe('sample.jpg')
    expect(photo.mime).toBe('image/jpeg')
    expect(photo.data_url.startsWith('data:image/jpeg;base64,')).toBe(true)
    expect(photo.id.startsWith('local-')).toBe(true)
  })

  it('falls back to jpeg when a camera file carries no mime', async () => {
    const file = new File([new Uint8Array([1])], 'IMG_0001.jpg')
    const photo = await readPhoto(file)
    expect(photo.mime).toBe('image/jpeg')
  })
})

describe('task chips (FE-7)', () => {
  it('toggles one task off and another on without ever repeating one', () => {
    expect(toggleTask(['inspection'], 'inspection')).toEqual([])
    expect(toggleTask(['inspection'], 'watering')).toEqual(['inspection', 'watering'])
    expect(toggleTask(['watering'], 'watering')).toEqual([])
  })
})
