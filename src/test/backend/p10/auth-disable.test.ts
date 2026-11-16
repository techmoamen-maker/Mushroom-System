import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { devPinFor } from '../../../../api/lib/dev-pins'
import {
  describeResult,
  errorCode,
  startConvexFarm,
  type Farm,
} from './convex-farm-harness'
import { internal } from '../../../../convex/_generated/api'

/**
 * A disabled account (is_active=false, pin_hash cleared) must not be able to log in,
 * even with the correct PIN. convex/auth_node.ts checks user.is_active first and
 * returns AUTH_USER_INACTIVE before any PIN verification.
 */
describe('a disabled account cannot log in', () => {
  let farm: Farm

  beforeAll(async () => {
    farm = await startConvexFarm()
    // Disable user 2 (a seed account) using the admin mutation, acting as user 1 (owner).
    await farm.t.mutation(internal.admin_ops.disableUser, {
      userId: '1',
      role: 'owner',
      id: '2',
      correlationId: 'test-disable-user-2',
    })
  })

  afterAll(async () => {
    await farm.close()
  })

  it('refuses login with correct PIN for a disabled account', async () => {
    const res = await farm.request('POST', '/auth/login', {
      body: { user_id: '2', pin: devPinFor('2') },
      token: null,
    })
    expect(res.status, describeResult(res)).toBe(403)
    expect(errorCode(res)).toBe('AUTH_USER_INACTIVE')
  })

  it('still allows login for an active account', async () => {
    const res = await farm.request('POST', '/auth/login', {
      body: { user_id: '1', pin: devPinFor('1') },
      token: null,
    })
    expect(res.status, describeResult(res)).toBe(200)
  })
})
