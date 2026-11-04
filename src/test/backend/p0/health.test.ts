import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { createApp } from '../../../../api/index'

interface DataEnvelope {
  data?: unknown
}

interface ErrorBody {
  error?: {
    code: string
    message: string
    retryable: boolean
    correlation_id: string
    details?: unknown
  }
}

describe('P0 baseline: error envelope, health path, legacy store retirement', () => {
  let server: Server
  let baseUrl: string

  beforeAll(async () => {
    server = createApp().listen(0)
    await new Promise<void>((resolve) => server.once('listening', resolve))
    const address = server.address() as AddressInfo
    baseUrl = `http://127.0.0.1:${address.port}`
  })

  afterAll(async () => {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })

  it('GET /api/health answers with the standard data envelope', async () => {
    const res = await fetch(`${baseUrl}/api/health`)
    expect(res.status).toBe(200)
    expect(res.headers.get('x-correlation-id')).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    )
    const body = (await res.json()) as DataEnvelope
    expect(body.data).toMatchObject({
      ok: true,
      version: expect.stringMatching(/^\d+\.\d+\.\d+$/),
      time: expect.any(String),
    })
  })

  it('unknown path answers with the standard error envelope and NOT_FOUND', async () => {
    const res = await fetch(`${baseUrl}/api/nope`)
    expect(res.status).toBe(404)
    const body = (await res.json()) as ErrorBody
    expect(body.error?.code).toBe('NOT_FOUND')
    expect(body.error?.retryable).toBe(false)
    expect(body.error?.correlation_id).toBeTruthy()
    expect(typeof body.error?.message).toBe('string')
  })

  it('POST /api/store (legacy blob route) is retired with 410', async () => {
    const res = await fetch(`${baseUrl}/api/store`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ everything: true }),
    })
    expect(res.status).toBe(410)
    const body = (await res.json()) as ErrorBody
    expect(body.error?.code).toBe('LEGACY_STORE_RETIRED')
    expect(body.error?.retryable).toBe(false)
  })

  it('an offline browser cannot be served a stored API answer', async () => {
    // A response with no freshness information is replayable from the browser cache with the network down
    // (measured in Playwright's Firefox), which would let a screen show a figure the server never confirmed.
    const ok = await fetch(`${baseUrl}/api/health`)
    expect(ok.status).toBe(200)
    expect(ok.headers.get('cache-control')).toBe('no-store')

    const missing = await fetch(`${baseUrl}/api/nope`)
    expect(missing.status).toBe(404)
    expect(missing.headers.get('cache-control')).toBe('no-store')

    const retired = await fetch(`${baseUrl}/api/store`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    expect(retired.status).toBe(410)
    expect(retired.headers.get('cache-control')).toBe('no-store')

    // The header is set by one middleware in front of every route, so a route that answers before reading
    // the body, or one that never matches, is covered by the same rule as a success.
    const malformed = await fetch(`${baseUrl}/api/health`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"not-json',
    })
    expect(malformed.status).toBe(400)
    expect(malformed.headers.get('cache-control')).toBe('no-store')
  })

  it('a malformed JSON body maps to VALIDATION_FAILED, never an HTML/plain crash', async () => {
    const res = await fetch(`${baseUrl}/api/health`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"not-json',
    })
    expect(res.status).toBe(400)
    const body = (await res.json()) as ErrorBody
    expect(body.error?.code).toBe('VALIDATION_FAILED')
  })
})
