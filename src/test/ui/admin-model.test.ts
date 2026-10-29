import { describe, expect, it } from 'vitest'
import { COPY } from '@/src/lib/i18n'
import { cssColor } from '@/src/lib/format'
import { CYCLE_PHASES } from '@/src/lib/data/schema/conventions'
import {
  ASSIGNABLE_ROLES,
  LIMIT_ROLES,
  USER_COLORS,
  appSettingsBody,
  approvalLimitsBody,
  auditActionLabel,
  deviceBody,
  diffPatch,
  isPin,
  newUserBody,
  roleLabel,
  thresholdLines,
  userFieldErrors,
  userPatchBody,
  type AppSettingsDraft,
  type LimitsDraft,
  type UserDraft,
} from '@/src/lib/adminModel'
import { appSettingsDoc, approvalLimitsDoc, thresholdsDoc, userRow } from './farm'

/**
 * PLAN §4.26–§4.27's write models, pinned against the server's own validators
 * (`api/routes/admin.ts:12-27`, `api/lib/resources.ts:300`). Three things are decided here
 * rather than in a component: a body carries only the fields the endpoint reads, a patch
 * carries only what the farmer changed, and a secret never survives longer than the request
 * that carried it (§INV-8).
 */

const SERVER_COLOR_RE = /^[0-9A-Fa-f]{6}$/

function draft(overrides: Partial<UserDraft> = {}): UserDraft {
  return { name: 'عامل الصوبة', role: 'harvesting_lead', pin: '1234', color: USER_COLORS[0] ?? '', isActive: true, ...overrides }
}

function limitsDraft(overrides: Partial<LimitsDraft> = {}): LimitsDraft {
  return { owner: '', supervisor: '', harvesting_lead: '', storekeeper: '', accountant: '', ownerNoLimit: false, ...overrides }
}

function appDraft(overrides: Partial<AppSettingsDraft> = {}): AppSettingsDraft {
  return { creditEnforcement: true, editWindowHours: '24', ...overrides }
}

describe('the PIN gate (§4.26, INV-8)', () => {
  it('accepts four digits and nothing else, the way createUserSchema does', () => {
    expect(isPin('1234')).toBe(true)
    for (const text of ['123', '12345', 'abcd', '12 3', '', '12.4']) {
      expect(isPin(text)).toBe(false)
    }
  })

  it('offers only colours the server validator takes', () => {
    for (const color of USER_COLORS) {
      expect(color).toMatch(SERVER_COLOR_RE)
      expect(cssColor(color)).toBe(`#${color}`)
    }
  })
})

describe('the user form (§4.26)', () => {
  it('names every field the form has to fill before it can post', () => {
    expect(userFieldErrors(draft(), [])).toEqual({})
    expect(userFieldErrors(draft({ name: '  ' }), [])).toEqual({ name: COPY.users.errName })
    expect(userFieldErrors(draft({ role: '' }), [])).toEqual({ role: COPY.users.errRole })
    expect(userFieldErrors(draft({ pin: '12' }), [])).toEqual({ pin: COPY.users.errPin })
    expect(userFieldErrors(draft({ color: '' }), [])).toEqual({ color: COPY.users.colorChoice })
  })

  it('refuses a name already on the server, trimmed the way the lock screen reads it', () => {
    expect(userFieldErrors(draft({ name: 'المالك' }), ['المالك '])).toEqual({ name: COPY.users.duplicateName })
  })

  it('sends exactly the five fields createUserSchema reads, with the name trimmed', () => {
    const built = newUserBody(draft({ name: '  عامل الصوبة  ' }))
    expect(built.errors).toEqual({})
    expect(Object.keys(built.body ?? {}).sort()).toEqual(['color', 'is_active', 'name', 'pin', 'role'])
    expect(built.body).toEqual({
      name: 'عامل الصوبة',
      role: 'harvesting_lead',
      pin: '1234',
      is_active: true,
      color: USER_COLORS[0],
    })
  })

  it('sends nothing at all when a field is wrong', () => {
    const built = newUserBody(draft({ pin: '12' }))
    expect(built.body).toBeNull()
    expect(built.errors.pin).toBe(COPY.users.errPin)
  })

  it('offers the five roles the server accepts, and says so for a role it does not know', () => {
    expect(ASSIGNABLE_ROLES).toEqual(['owner', 'supervisor', 'harvesting_lead', 'storekeeper', 'accountant'])
    expect(roleLabel('owner')).toBe(COPY.roles.owner)
    expect(roleLabel('floor_hand')).toBe(COPY.roles.unknown)
  })

  it('builds a patch out of what changed and returns null for a no-op', () => {
    expect(userPatchBody({})).toBeNull()
    expect(userPatchBody({ name: '   ' })).toBeNull()
    expect(userPatchBody({ color: '' })).toBeNull()
    expect(userPatchBody({ role: 'storekeeper' })).toEqual({ role: 'storekeeper' })
    expect(userPatchBody({ isActive: false })).toEqual({ is_active: false })
    expect(userPatchBody({ name: ' باسم ', isActive: true })).toEqual({ name: 'باسم', is_active: true })
  })
})

describe('diffPatch and the app settings (§4.27)', () => {
  it('leaves the envelope fields out of a patch and answers null when nothing moved', () => {
    expect(diffPatch({ credit_enforcement: true }, { credit_enforcement: false, id: 'app', rev: 9 })).toEqual({
      credit_enforcement: false,
    })
    expect(diffPatch({ a: 1 }, { a: 1, rev: 3 })).toBeNull()
  })

  it('sends only the two fields the farmer owns, never the server-fixed ones back', () => {
    const before = appSettingsDoc()
    expect(appSettingsBody(before, appDraft()).body).toBeNull()
    expect(appSettingsBody(before, appDraft({ creditEnforcement: false })).body).toEqual({ credit_enforcement: false })
    expect(appSettingsBody(before, appDraft({ editWindowHours: '30' })).body).toEqual({ production_edit_window_hours: 30 })

    const both = appSettingsBody(before, appDraft({ creditEnforcement: false, editWindowHours: '6' })).body ?? {}
    expect(Object.keys(both).sort()).toEqual(['credit_enforcement', 'production_edit_window_hours'])
    for (const fixed of ['currency', 'timezone', 'write_mode', 'schema_version', 'id', 'rev']) {
      expect(both[fixed]).toBeUndefined()
    }
  })

  it('keeps a nonsense edit window off the wire', () => {
    for (const text of ['abc', '', '-3', '1.5.5']) {
      const built = appSettingsBody(appSettingsDoc(), appDraft({ editWindowHours: text }))
      expect(built.body).toBeNull()
      expect(built.errors.editWindowHours).toBe(COPY.fields.errCount)
    }
  })
})

describe('approval limits (§4.27)', () => {
  it('treats a blank field as "leave it alone" and sends nothing', () => {
    const before = approvalLimitsDoc()
    expect(Object.keys(before).sort()).toEqual([...LIMIT_ROLES, 'id', 'rev'].sort())
    expect(approvalLimitsBody(before, limitsDraft()).body).toBeNull()
  })

  it('sends only the role that was typed, in piastres from the one money parser', () => {
    const built = approvalLimitsBody(approvalLimitsDoc(), limitsDraft({ supervisor: '2500' }))
    expect(built.errors).toEqual({})
    expect(built.body).toEqual({ supervisor: 250_000 })
  })

  it('refuses to re-send a limit nobody changed, even when the box holds the current figure', () => {
    expect(approvalLimitsBody(approvalLimitsDoc(), limitsDraft({ accountant: '5000' })).body).toBeNull()
  })

  it('says "no limit" for the owner the way the server stores it', () => {
    expect(approvalLimitsBody(approvalLimitsDoc({ owner: 1_000_000 }), limitsDraft({ ownerNoLimit: true })).body).toEqual({
      owner: null,
    })
    expect(approvalLimitsBody(approvalLimitsDoc(), limitsDraft({ ownerNoLimit: true })).body).toBeNull()
  })

  it('keeps a bad amount out of the body and names the role it belongs to', () => {
    const built = approvalLimitsBody(approvalLimitsDoc(), limitsDraft({ storekeeper: '1.2.3', harvesting_lead: '-1' }))
    expect(built.body).toBeNull()
    expect(Object.keys(built.errors).sort()).toEqual(['harvesting_lead', 'storekeeper'])
    expect(built.errors.storekeeper).toBe(COPY.fields.errMoney)
  })
})

describe('thresholds and devices (§4.27)', () => {
  it('lists the phases in the schema order and invents none', () => {
    expect(thresholdLines(undefined)).toEqual([])
    const lines = thresholdLines(thresholdsDoc(['harvesting', 'incubation', 'rogue_phase']))
    expect(lines.map((line) => line.phase)).toEqual(['incubation', 'harvesting'])
    expect(lines[0]).toEqual({
      phase: 'incubation',
      airMin: 18_000,
      airMax: 24_000,
      humidityMin: 750_000,
      humidityMax: 900_000,
      co2Max: 1_200_000,
    })
    expect(CYCLE_PHASES.length).toBeGreaterThan(lines.length)
  })

  it('names a known action and keeps an unknown one as the code the server wrote', () => {
    expect(auditActionLabel('login_failed')).toBe(COPY.auditActions.login_failed)
    expect(auditActionLabel('quantum_leap')).toBe('quantum_leap')
  })

  it('sends the three fields deviceConfig requires and refuses an empty one', () => {
    expect(deviceBody({ chamberId: '', name: 'حساس' }).errors.chamberId).toBe(COPY.cycle.errChamber)
    expect(deviceBody({ chamberId: '12', name: '  ' }).errors.name).toBe(COPY.settings.deviceName)
    expect(deviceBody({ chamberId: '', name: '' }).body).toBeNull()
    expect(deviceBody({ chamberId: '12', name: ' حساس الصوبة ' }).body).toEqual({
      chamber_id: '12',
      name: 'حساس الصوبة',
      is_active: true,
    })
  })

  it('keeps the stored hash on the server side of the wire', () => {
    expect(userRow().pin_hash).toBe('never-on-the-wire')
    expect(newUserBody(draft()).body).not.toHaveProperty('pin_hash')
  })
})
