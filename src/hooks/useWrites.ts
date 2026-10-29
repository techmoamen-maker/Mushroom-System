import { useCallback, useState } from 'react'
import { ClientError, NETWORK_ERROR_CODE } from '@/src/lib/errors'
import { COPY } from '@/src/lib/i18n'
import type { ApiClient } from '@/src/lib/data/api-client'
import { getRuntime, type WriteInput } from '@/src/hooks/runtime'
import { useSyncSnapshot } from '@/src/hooks/useSyncState'

/**
 * Write paths (PLAN-frontend.md §3.1).
 *
 * `useWrite` is the durable path: one Dexie transaction holds the optimistic row
 * and the outbox row, so a write survives a reload and lands when the network
 * returns (FE-3, FE-4).
 *
 * `useAction` is for the server's action endpoints (phase change, close, approve,
 * invoice, payment, return, stock movement, manual reading). They are not CRUD
 * documents, so the outbox cannot carry them: offline they are refused with the
 * real reason rather than a fake local success.
 */

export interface WriteCopy {
  success?: string
  duplicate?: string
}

export interface WriteController {
  busy: boolean
  error: ClientError | null
  write: (input: WriteInput, copy?: WriteCopy) => Promise<boolean>
}

export function useWrite(): WriteController {
  const runtime = getRuntime()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ClientError | null>(null)

  const write = useCallback(
    async (input: WriteInput, copy: WriteCopy = {}): Promise<boolean> => {
      setBusy(true)
      setError(null)
      try {
        const result = await runtime.submitWrite(input)
        if (result.duplicate) {
          runtime.toast('info', copy.duplicate ?? COPY.sync.duplicate)
          return false
        }
        if (copy.success !== undefined) {
          runtime.toast('success', copy.success)
        }
        return true
      } catch (err) {
        const clientError = err instanceof ClientError ? err : null
        setError(clientError)
        runtime.toast('error', clientError?.message ?? COPY.states.errorGeneric)
        return false
      } finally {
        setBusy(false)
      }
    },
    [runtime],
  )

  return { busy, error, write }
}

export interface ActionCopy {
  success?: string
  /** Shown when the device is offline: this class of write needs the server. */
  needsConnection?: string
  /** Pull this cached collection after a successful action. */
  collection?: string
  /**
   * PLAN §4.12/§4.16 name the Arabic a business guard must show. The server already
   * answers with its own Arabic (`api/lib/errors.ts`), so this map only overrides the
   * wording for the codes a screen is expected to explain — never for a crash, and the
   * correlation id travels with the toast either way.
   */
  guards?: Record<string, string>
}

export interface ActionController {
  busy: boolean
  error: ClientError | null
  run: <T>(action: (api: ApiClient) => Promise<T>, copy?: ActionCopy) => Promise<T | null>
}

export function useAction(): ActionController {
  const runtime = getRuntime()
  const snapshot = useSyncSnapshot()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ClientError | null>(null)

  const run = useCallback(
    async <T,>(action: (api: ApiClient) => Promise<T>, copy: ActionCopy = {}): Promise<T | null> => {
      if (!snapshot.reachable || !navigator.onLine) {
        runtime.toast('warning', copy.needsConnection ?? COPY.states.offlineBanner, { sticky: true })
        return null
      }
      setBusy(true)
      setError(null)
      try {
        const result = await action(runtime.api)
        if (copy.success !== undefined) {
          runtime.toast('success', copy.success)
        }
        await runtime.refresh({ collection: copy.collection, silent: true })
        return result
      } catch (err) {
        const clientError = err instanceof ClientError ? err : null
        setError(clientError)
        if (clientError !== null && clientError.status === 401) {
          runtime.sessionExpired()
          return null
        }
        if (clientError?.code === NETWORK_ERROR_CODE) {
          runtime.toast('warning', copy.needsConnection ?? COPY.states.offlineBanner, { sticky: true })
          return null
        }
        const guard = clientError === null ? null : copy.guards?.[clientError.code] ?? null
        runtime.toast('error', guard ?? clientError?.message ?? COPY.states.errorGeneric, {
          correlationId: clientError?.correlationId ?? null,
        })
        return null
      } finally {
        setBusy(false)
      }
    },
    [runtime, snapshot.reachable],
  )

  return { busy, error, run }
}
