import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { addDeviceFixture, startFarm, type Farm } from './farm-harness'

/**
 * P0-5: `/sync` ships raw repo rows, and two of those collections carry credentials — a
 * 4-digit PIN hash and a device key hash, both crackable offline. `firestore.rules:18-19`
 * states the policy: hashes never leave the server. The assertion is on the serialised body
 * *and* on the stored value, so masking or renaming would not pass.
 */

describe('/sync never ships a credential', () => {
  let farm: Farm
  let storedPinHash: string

  beforeAll(async () => {
    farm = await startFarm()
    await addDeviceFixture(farm, 'dev-sync', 'حساس الصوبة')
    const owner = await farm.repo.get('users', '1')
    storedPinHash = String(owner?.['pin_hash'] ?? '')
  })

  afterAll(async () => {
    await farm.close()
  })

  it('strips pin_hash from every user row and still sends the user', async () => {
    const res = await farm.get('/sync/users')
    expect(res.status).toBe(200)
    const rows = res.body['data'] as Array<Record<string, unknown>>
    expect(rows.length).toBeGreaterThan(0)
    expect(JSON.stringify(res.body)).not.toContain('pin_hash')
    expect(JSON.stringify(res.body)).not.toContain(storedPinHash)
    expect(rows.some((row) => row['id'] === '1' && typeof row['name'] === 'string')).toBe(true)
  })

  it('strips key_hash from every device row and still sends the device', async () => {
    const res = await farm.get('/sync/devices')
    expect(res.status).toBe(200)
    const rows = res.body['data'] as Array<Record<string, unknown>>
    expect(rows.some((row) => row['id'] === 'dev-sync')).toBe(true)
    expect(JSON.stringify(res.body)).not.toContain('key_hash')
  })

  it('does not mutate the stored row while serving the sanitised copy', async () => {
    await farm.get('/sync/users')
    const owner = await farm.repo.get('users', '1')
    expect(owner?.['pin_hash']).toBe(storedPinHash)
  })
})
