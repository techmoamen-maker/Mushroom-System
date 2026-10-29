import { getMeta, setMeta, type MushroomDb } from '@/src/lib/data/db'

/**
 * QR targets (PLAN §6.2). A sticker carries either a chamber-door URL `…/r/c/{code}`
 * or a cycle-card URL `…/r/b/{batch_id}`; a farmer may also type the bare code when
 * the camera is unavailable. Both forms resolve to the same deep-link route, so the
 * server — never this file — decides whether the code exists.
 */

export type ScanTarget = { kind: 'chamber'; code: string } | { kind: 'cycle'; batchId: string }

/** The URL shape a sticker prints, or the same path typed without an origin. */
const DEEP_LINK = /\/r\/([cb])\/([^/?#\s]+)/

/**
 * A bare code is a batch when it carries the server's batch suffix (`GH01-B2026-05`,
 * `api/routes/cycles.ts` mints `…-B{year}-{n}`); anything shorter is a chamber code
 * (`GH01`, and the §7 bidi list's `GH01-C3`).
 */
const BATCH_SUFFIX = /-B\d{4}-\d+$/

/** Codes and batch ids are Latin runs with hyphens; anything else is not a sticker. */
const BARE_CODE = /^[A-Za-z0-9_-]+$/

export function classifyScan(raw: string): ScanTarget | null {
  const text = raw.trim()
  if (text === '') {
    return null
  }
  const link = DEEP_LINK.exec(text)
  const marker = link?.[1]
  const value = link?.[2]
  if (marker !== undefined && value !== undefined) {
    const decoded = decodeSegment(value)
    if (decoded === null) {
      return null
    }
    return marker === 'c' ? { kind: 'chamber', code: decoded } : { kind: 'cycle', batchId: decoded }
  }
  if (!BARE_CODE.test(text)) {
    return null
  }
  const upper = text.toUpperCase()
  return BATCH_SUFFIX.test(upper) ? { kind: 'cycle', batchId: upper } : { kind: 'chamber', code: upper }
}

function decodeSegment(value: string): string | null {
  try {
    const decoded = decodeURIComponent(value)
    return BARE_CODE.test(decoded) ? decoded.toUpperCase() : null
  } catch {
    // A percent-escape that is not valid UTF-8 is a broken sticker, not a code.
    return null
  }
}

export function deepLinkPath(target: ScanTarget): string {
  return target.kind === 'chamber'
    ? `/r/c/${encodeURIComponent(target.code)}`
    : `/r/b/${encodeURIComponent(target.batchId)}`
}

const RECENT_KEY = 'qr_recent_codes'
const RECENT_LIMIT = 5

/** Newest first, so the first chip is the chamber the farmer walked out of. */
export async function recentCodes(db: MushroomDb): Promise<string[]> {
  const stored = await getMeta(db, RECENT_KEY)
  if (stored === null) {
    return []
  }
  try {
    const parsed: unknown = JSON.parse(stored)
    if (!Array.isArray(parsed)) {
      return []
    }
    return parsed.filter((item): item is string => typeof item === 'string').slice(0, RECENT_LIMIT)
  } catch {
    // A torn write in `meta` costs one chip list, not the scan.
    return []
  }
}

export async function rememberCode(db: MushroomDb, target: ScanTarget): Promise<void> {
  const code = target.kind === 'chamber' ? target.code : target.batchId
  const previous = await recentCodes(db)
  const next = [code, ...previous.filter((item) => item !== code)].slice(0, RECENT_LIMIT)
  await setMeta(db, RECENT_KEY, JSON.stringify(next))
}
