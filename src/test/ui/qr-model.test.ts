import { describe, expect, it } from 'vitest'
import { createDb, setMeta } from '@/src/lib/data/db'
import { deepLinkPath, classifyScan, recentCodes, rememberCode } from '@/src/lib/qrModel'

/**
 * PLAN §6.2. A sticker is a string the farmer never chose, so the classifier's only job
 * is to decide which deep link can ask the server about it — and to say `null` when the
 * string is not a code at all, rather than guess a chamber out of it.
 */

describe('classifyScan (§4.28)', () => {
  it('takes the code out of a printed sticker URL', () => {
    expect(classifyScan('https://farm.local/r/c/GH01')).toEqual({ kind: 'chamber', code: 'GH01' })
    expect(classifyScan('https://farm.local/r/b/GH01-B2026-05?x=1')).toEqual({
      kind: 'cycle',
      batchId: 'GH01-B2026-05',
    })
  })

  it('takes it out of the bare path a note app would open', () => {
    expect(classifyScan('/r/c/GH01')).toEqual({ kind: 'chamber', code: 'GH01' })
  })

  it('reads a typed code the same way as the sticker that carries it', () => {
    expect(classifyScan('  GH01  ')).toEqual({ kind: 'chamber', code: 'GH01' })
    expect(classifyScan('GH01-C3')).toEqual({ kind: 'chamber', code: 'GH01-C3' })
  })

  it('calls the server batch suffix a cycle and everything shorter a chamber', () => {
    expect(classifyScan('GH01-B2026-05')).toEqual({ kind: 'cycle', batchId: 'GH01-B2026-05' })
    expect(classifyScan('gh01-b2026-5')).toEqual({ kind: 'cycle', batchId: 'GH01-B2026-5' })
  })

  it('refuses what is not a code, so no screen ever opens a wrong chamber', () => {
    expect(classifyScan('')).toBeNull()
    expect(classifyScan('   ')).toBeNull()
    expect(classifyScan('مشروم')).toBeNull()
    expect(classifyScan('https://farm.local/reports')).toBeNull()
    expect(classifyScan('/r/c/')).toBeNull()
  })

  it('survives a broken percent escape instead of throwing', () => {
    expect(classifyScan('/r/c/%E0%A4%A')).toBeNull()
  })

  it('builds the route the shell resolves', () => {
    const target = classifyScan('GH01-B2026-05')
    expect(target).not.toBeNull()
    if (target === null) {
      return
    }
    expect(deepLinkPath(target)).toBe('/r/b/GH01-B2026-05')
  })
})

describe('recent codes (§6.2 quick-pick)', () => {
  function freshDb() {
    return createDb(`qr-recent-${Math.random().toString(36).slice(2)}`)
  }

  it('starts empty on a device that never scanned', async () => {
    expect(await recentCodes(freshDb())).toEqual([])
  })

  it('keeps the newest code first and never repeats it', async () => {
    const db = freshDb()
    const first = classifyScan('GH01')
    const second = classifyScan('GH02')
    if (first === null || second === null) {
      throw new Error('fixture codes must classify')
    }
    await rememberCode(db, first)
    await rememberCode(db, second)
    await rememberCode(db, first)
    expect(await recentCodes(db)).toEqual(['GH01', 'GH02'])
  })

  it('stores a batch id as the label the farmer typed, and caps the list at five', async () => {
    const db = freshDb()
    for (const index of [1, 2, 3, 4, 5, 6]) {
      const target = classifyScan(`GH0${index}-B2026-0${index}`)
      if (target === null) {
        throw new Error(`fixture batch ${index} must classify`)
      }
      await rememberCode(db, target)
    }
    const list = await recentCodes(db)
    expect(list).toHaveLength(5)
    expect(list[0]).toBe('GH06-B2026-06')
  })

  it('reads a torn `meta` row as an empty list, not a crash', async () => {
    const db = freshDb()
    await setMeta(db, 'qr_recent_codes', '{not json')
    expect(await recentCodes(db)).toEqual([])
    await setMeta(db, 'qr_recent_codes', JSON.stringify([1, 'GH01', null]))
    expect(await recentCodes(db)).toEqual(['GH01'])
  })
})
