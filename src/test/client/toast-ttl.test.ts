import { describe, expect, it, vi } from 'vitest'
import { MushroomDb } from '../../../src/lib/data/db'
import { Runtime } from '../../../src/hooks/runtime'

/**
 * A confirmation toast leaves the screen by itself 4 s after it appears; an error toast stays until the
 * farmer dismisses it, because a farmer who is offline has nowhere to retry from.
 *
 * `src/test/ui/mock-server.ts:installRuntime` lengthens that 4 s window so a UI test that reads a toast
 * off the screen is not racing the machine's clock — that race is what made `ai-diagnose.test.tsx` red on
 * a loaded box and green on an idle one. This file is the price of the seam: the production default and
 * the sticky rule, pinned here against a clock this test owns.
 */

const ANSWER = new Response(JSON.stringify({ data: [], next_cursor: null }), {
  status: 200,
  headers: { 'content-type': 'application/json' },
})

function makeRuntime(options: { toastTtlMs?: number } = {}): Runtime {
  const db = new MushroomDb(`toast-ttl-${Math.random().toString(36).slice(2)}`)
  return new Runtime({
    db,
    fetchImpl: async () => ANSWER,
    baseUrl: '/api',
    collections: [],
    ...options,
  })
}

describe('the toast lifetime', () => {
  it('a confirmation toast is on screen until the 4 s default and gone at it', async () => {
    vi.useFakeTimers()
    try {
      const app = makeRuntime()
      app.toast('success', 'تم الحفظ')
      expect(app.toasts.get()).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(3_999)
      expect(app.toasts.get(), 'one millisecond short of the TTL is still on screen').toHaveLength(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(app.toasts.get(), 'the default TTL is 4 s and the toast goes at it').toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('an error toast stays until someone dismisses it', async () => {
    vi.useFakeTimers()
    try {
      const app = makeRuntime()
      app.toast('error', 'الخدمة مش مفعّلة')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(app.toasts.get(), 'an error does not walk itself off the screen').toHaveLength(1)
      const id = app.toasts.get()[0]?.id as string
      app.dismissToast(id)
      expect(app.toasts.get()).toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('the sticky default follows the tone, and either tone can say otherwise', async () => {
    vi.useFakeTimers()
    try {
      const app = makeRuntime()
      app.toast('error', 'رفض الخادم', { sticky: false })
      app.toast('success', 'باقي مفتوح', { sticky: true })
      await vi.advanceTimersByTimeAsync(4_000)
      const left = app.toasts.get().map((toast) => String(toast.text))
      expect(left).toEqual(['باقي مفتوح'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('the seam the UI harness uses really moves the window', async () => {
    vi.useFakeTimers()
    try {
      const app = makeRuntime({ toastTtlMs: 500 })
      app.toast('info', 'قصير')
      await vi.advanceTimersByTimeAsync(499)
      expect(app.toasts.get()).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(app.toasts.get(), 'the option replaces the default, it does not add to it').toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })
})
