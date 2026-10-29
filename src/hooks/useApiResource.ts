import { useCallback, useEffect, useRef, useState } from 'react'
import { ClientError, NETWORK_ERROR_CODE } from '@/src/lib/errors'
import type { ApiClient } from '@/src/lib/data/api-client'
import { getRuntime } from '@/src/hooks/runtime'

/**
 * Direct-API reads (PLAN-frontend.md §3.2): server-derived numbers and
 * time-bounded windows. FE-8 — every consumer gets loading / empty / error /
 * offline / success from one place, and a failed reload keeps the last good
 * value visible with `stale` set instead of blanking the screen.
 */

export type ResourceStatus = 'loading' | 'success' | 'empty' | 'error' | 'offline'

export interface Resource<T> {
  status: ResourceStatus
  data: T | null
  error: ClientError | null
  stale: boolean
  reload: () => void
}

export interface ResourceOptions<T> {
  isEmpty?: (data: T) => boolean
  /** `false` holds the read back (missing deps); the resource keeps its last state. */
  enabled?: boolean
  /** §6.4: re-read on this interval, but only while the app is actually on screen. */
  pollMs?: number
}

interface State<T> {
  status: ResourceStatus
  data: T | null
  error: ClientError | null
  stale: boolean
}

const INITIAL: State<never> = { status: 'loading', data: null, error: null, stale: false }

export function useApiResource<T>(
  load: (api: ApiClient) => Promise<T>,
  deps: readonly unknown[],
  options: ResourceOptions<T> = {},
): Resource<T> {
  const runtime = getRuntime()
  const loadRef = useRef(load)
  loadRef.current = load
  const optionsRef = useRef(options)
  optionsRef.current = options

  const [state, setState] = useState<State<T>>(INITIAL)
  const [nonce, setNonce] = useState(0)
  const reload = useCallback(() => setNonce((value) => value + 1), [])

  useEffect(() => {
    if (optionsRef.current.enabled === false) {
      return
    }
    let cancelled = false
    setState((current) => ({
      ...current,
      status: current.data === null ? 'loading' : current.status,
      stale: current.data !== null,
    }))
    void (async () => {
      try {
        const next = await loadRef.current(runtime.api)
        if (cancelled) {
          return
        }
        // A payload without the documented `data` member is an empty read, not a crash.
        const value: T | null = next == null ? null : next
        const isEmpty = value === null || (optionsRef.current.isEmpty?.(value) ?? false)
        setState({ status: isEmpty ? 'empty' : 'success', data: value, error: null, stale: false })
      } catch (err) {
        if (cancelled) {
          return
        }
        const clientError = err instanceof ClientError ? err : null
        if (clientError !== null && clientError.status === 401) {
          runtime.sessionExpired()
          return
        }
        const offline = clientError?.code === NETWORK_ERROR_CODE
        setState((current) => ({
          status: offline ? 'offline' : 'error',
          data: current.data,
          error: clientError,
          stale: current.data !== null,
        }))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [...deps, nonce, runtime])

  // A feed is only worth refreshing while the farmer is looking at it: an alert
  // list that polls in a background tab burns data on a farm plan (§6.4).
  useEffect(() => {
    const pollMs = optionsRef.current.pollMs
    if (pollMs === undefined || pollMs <= 0 || optionsRef.current.enabled === false) {
      return
    }
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        setNonce((value) => value + 1)
      }
    }, pollMs)
    return () => {
      window.clearInterval(timer)
    }
  }, [...deps, runtime])

  return { ...state, reload }
}
