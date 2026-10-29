import { useCallback, useEffect, useRef, useState } from 'react'
import { ClientError, NETWORK_ERROR_CODE } from '@/src/lib/errors'
import type { ApiClient } from '@/src/lib/data/api-client'
import { getRuntime } from './runtime'

/**
 * Cursor pagination (backend §3.3: lists return `{data, next_cursor}`). Pages
 * append; nothing here sorts and nothing here totals — the server ordered it and
 * the server counts it (FE-5, FE-8). A failed first page leaves `rows` empty and
 * `offline` set so the screen can fall back to its cached collection.
 */
export interface CursorPage<T> {
  data: T[]
  next_cursor: string | null
}

export interface CursorListState<T> {
  rows: T[]
  loading: boolean
  loadingMore: boolean
  error: ClientError | null
  offline: boolean
  hasNext: boolean
  reload: () => void
  loadMore: () => void
}

export function useCursorList<T>(
  fetchPage: (api: ApiClient, cursor: string | null) => Promise<CursorPage<T>>,
  deps: readonly unknown[],
  enabled = true,
): CursorListState<T> {
  const runtime = getRuntime()
  const fetchRef = useRef(fetchPage)
  fetchRef.current = fetchPage

  const [rows, setRows] = useState<T[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(enabled)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<ClientError | null>(null)
  const [offline, setOffline] = useState(false)
  const [nonce, setNonce] = useState(0)
  const inflight = useRef(false)

  useEffect(() => {
    if (!enabled) {
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    setError(null)
    setOffline(false)
    void fetchRef
      .current(runtime.api, null)
      .then((page) => {
        if (cancelled) {
          return
        }
        setRows(page.data)
        setCursor(page.next_cursor)
      })
      .catch((caught: unknown) => {
        if (cancelled) {
          return
        }
        const clientError = caught instanceof ClientError ? caught : null
        if (clientError !== null && clientError.status === 401) {
          runtime.sessionExpired()
          return
        }
        setError(clientError)
        setOffline(clientError !== null && clientError.code === NETWORK_ERROR_CODE)
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [...deps, nonce, enabled, runtime])

  const loadMore = useCallback(() => {
    if (cursor === null || inflight.current) {
      return
    }
    inflight.current = true
    setLoadingMore(true)
    void fetchRef
      .current(runtime.api, cursor)
      .then((page) => {
        setRows((current) => [...current, ...page.data])
        setCursor(page.next_cursor)
      })
      .catch((caught: unknown) => {
        const clientError = caught instanceof ClientError ? caught : null
        if (clientError !== null && clientError.status === 401) {
          runtime.sessionExpired()
          return
        }
        setError(clientError)
        setOffline(clientError !== null && clientError.code === NETWORK_ERROR_CODE)
      })
      .finally(() => {
        inflight.current = false
        setLoadingMore(false)
      })
  }, [cursor, runtime])

  const reload = useCallback(() => {
    setRows([])
    setCursor(null)
    setNonce((value) => value + 1)
  }, [])

  return { rows, loading, loadingMore, error, offline, hasNext: cursor !== null, reload, loadMore }
}
