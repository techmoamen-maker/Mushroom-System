import { useSyncExternalStore } from 'react'
import { getRuntime, type SyncSnapshot, type Toast } from '@/src/hooks/runtime'

export function useSyncSnapshot(): SyncSnapshot {
  const runtime = getRuntime()
  return useSyncExternalStore(runtime.sync.subscribe, runtime.sync.get, runtime.sync.get)
}

export function useToasts(): Toast[] {
  const runtime = getRuntime()
  return useSyncExternalStore(runtime.toasts.subscribe, runtime.toasts.get, runtime.toasts.get)
}
